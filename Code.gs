/**
 * German Word Tracker.
 *
 * Bound to the "German Word Tracker" spreadsheet.
 * Put your free Gemini key in Script properties as GEMINI_API_KEY.
 * Change MODEL here if you use a different Gemini model, then deploy a new version.
 * Flash-Lite is the free-tier default: higher daily quota and lower latency than Flash.
 *
 * Words stays one row per German word. Uploads is one row per photo.
 * Occurrences links a photo to each word in it, with how many times it appears.
 * Run migrateLegacyPhotos once from the editor after pasting this file.
 * Setup steps are in README.md.
 */

var MODEL = 'gemini-3.5-flash-lite';
var FALLBACK_MODEL = 'gemini-3.1-flash-lite';
var CAPTURE_PASSWORD = 'DE123';

var EXACT_HEADER = 'Exact words count increase';
var PHOTO_HEADER = 'Words count increase in photo';
var HEADERS = ['Date', 'Time', 'German', 'English', 'Article', 'Example', 'Source', EXACT_HEADER, PHOTO_HEADER];
var UPLOAD_HEADERS = ['Upload ID', 'Date', 'Time', 'Description', 'Words found', 'Words added', 'Title', 'Photo'];
var OCCURRENCE_HEADERS = ['Upload ID', 'German', 'Count'];
var GAME_SHEET = 'Game History';
var GAME_HEADERS = ['Date', 'Time', 'Player', 'Direction', 'German', 'English', 'Chosen'];

var EXTRACTION_PROMPT = [
  'Extract German vocabulary from this photo. The photo may show a page, a sign, a menu, handwriting, or a screen.',
  'Also describe the photo in English.',
  'Rules:',
  '- description: one or two sentences on what kind of image this is and what it shows.',
  '- words: each dictionary word once, in reading order.',
  '- word: dictionary form. Nouns in nominative singular. Verbs as infinitives. Adjectives in their base form.',
  '- Do not list articles (der, die, das, ein, eine) as their own words. For a noun, put der, die, or das in article. Otherwise leave article empty.',
  '- gloss: a short English translation.',
  '- example: one short, simple German sentence that uses the word. Leave it empty if you cannot write one.',
  '- count: how many times that word is visible in the photo. Three copies of the same word means 3.',
  '- Skip numbers, punctuation, URLs, and words that are not German.',
  '- Skip a word you cannot read.',
  '- If there are no German words, return an empty words array and still include the description.',
  'Use the JSON schema. Do not add any other text.'
].join('\n');

var RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    description: { type: 'STRING' },
    words: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          word: { type: 'STRING' },
          gloss: { type: 'STRING' },
          article: { type: 'STRING' },
          example: { type: 'STRING' },
          count: { type: 'INTEGER' }
        },
        required: ['word', 'gloss', 'article', 'example', 'count']
      }
    }
  },
  required: ['description', 'words']
};

var LOOKUP_SCHEMA = {
  type: 'OBJECT',
  properties: {
    word: { type: 'STRING' },
    gloss: { type: 'STRING' },
    article: { type: 'STRING' },
    example: { type: 'STRING' }
  },
  required: ['word', 'gloss', 'article', 'example']
};

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('German Word Tracker')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function listUploads() {
  return loadViews_().uploads;
}

function listWords() {
  return loadViews_().words;
}

function saveGamePlayer(name) {
  var player = cleanPlayerName_(name);
  if (!player) throw new Error('Add a name first.');
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sheet = getGameSheet_();
    var rows = readGameHistory_(sheet);
    if (!playerKnown_(rows, player)) {
      appendGameRow_(sheet, {
        date: gameDate_(),
        time: gameTime_(),
        player: player,
        direction: '',
        german: '',
        english: '',
        chosen: ''
      });
      rows = readGameHistory_(sheet);
    }
    return { player: savedPlayerName_(rows, player), misses: gameMissesForPlayer_(rows, player) };
  } finally {
    lock.releaseLock();
  }
}

function listGameMisses(player) {
  var name = cleanPlayerName_(player);
  if (!name) throw new Error('Add a name first.');
  return gameMissesForPlayer_(readGameHistory_(getGameSheet_()), name);
}

function saveGameMiss(player, miss) {
  var name = cleanPlayerName_(player);
  if (!name) throw new Error('Add a name first.');
  var item = cleanGameMiss_(miss);
  if (!item) throw new Error('Could not save that wrong answer.');
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sheet = getGameSheet_();
    var rows = readGameHistory_(sheet);
    if (!playerKnown_(rows, name)) {
      appendGameRow_(sheet, {
        date: gameDate_(),
        time: gameTime_(),
        player: name,
        direction: '',
        german: '',
        english: '',
        chosen: ''
      });
    }
    appendGameRow_(sheet, {
      date: gameDate_(),
      time: gameTime_(),
      player: savedPlayerName_(rows, name) || name,
      direction: item.direction,
      german: item.german,
      english: item.english,
      chosen: item.chosen
    });
    return gameMissesForPlayer_(readGameHistory_(sheet), name);
  } finally {
    lock.releaseLock();
  }
}

function processImage(dataUrl, title, password) {
  requireCapturePassword_(password);
  var named = cleanTitle_(title);
  if (!named) throw new Error('Add a title first.');
  var blob = dataUrlToBlob_(dataUrl);
  var file = DriveApp.createFile(blob);
  var saved = false;
  try {
    file.setName(photoFileName_(named));
    var parsed = callGemini_(file.getBlob());
    var lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      var ss = getSpreadsheet_();
      applyMigration_(ss);
      var result = savePhoto_(ss, parsed, named, file.getUrl());
      saved = true;
      return result;
    } finally {
      lock.releaseLock();
    }
  } finally {
    if (!saved) {
      try {
        file.setTrashed(true);
      } catch (trashError) {
        // A failed photo is only a temporary copy. Keep the original failure if trash fails.
      }
    }
  }
}

function lookupWord(query) {
  var asked = cleanLookupQuery_(query);
  if (!asked) throw new Error('Type a word first.');
  var saved = savedLookupForQuery_(getSpreadsheet_(), asked);
  if (saved && saved.english) return saved;
  var parsed = callGeminiLookup_(asked);
  var item = lookupItem_(parsed, asked);
  if (!item.german || !item.english) throw new Error('Could not look up that word.');
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    return saveLookupWord_(getSpreadsheet_(), item);
  } finally {
    lock.releaseLock();
  }
}

function getUploadPhoto(uploadId) {
  var sheet = getSpreadsheet_().getSheetByName('Uploads');
  if (!sheet) throw new Error('That photo is not in the sheet.');
  var match = null;
  readUploads_(sheet).forEach(function (row) {
    if (row.id === String(uploadId || '')) match = row;
  });
  if (!match) throw new Error('That upload is not in the sheet.');
  var fileId = fileIdFromPhoto_(match.photo);
  if (!fileId) throw new Error('This upload has no photo.');
  var blob = DriveApp.getFileById(fileId).getBlob();
  var mime = blob.getContentType() || 'image/jpeg';
  return 'data:' + mime + ';base64,' + Utilities.base64Encode(blob.getBytes());
}

/**
 * Run once from the Apps Script editor (select migrateLegacyPhotos, then Run).
 * Groups existing photo rows that share a date and time into one imported upload
 * and writes an occurrence for each word. Safe to run again.
 */
function migrateLegacyPhotos() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    return applyMigration_(getSpreadsheet_());
  } finally {
    lock.releaseLock();
  }
}

function loadViews_() {
  var ss = getSpreadsheet_();
  var wordsSheet = getWordsSheet_(ss);
  var uploadsSheet = ss.getSheetByName('Uploads');
  var occurrencesSheet = ss.getSheetByName('Occurrences');
  var words = wordRecords_(readGrid_(wordsSheet)).filter(function (row) {
    return row.german;
  });
  var uploads = uploadsSheet ? readUploads_(uploadsSheet) : [];
  var occurrences = occurrencesSheet ? readOccurrences_(occurrencesSheet) : [];
  return buildViews_(words, uploads, occurrences);
}

function applyMigration_(ss) {
  var wordsSheet = getWordsSheet_(ss);
  var uploadsSheet = ensureSheet_(ss, 'Uploads', UPLOAD_HEADERS);
  var occurrencesSheet = ensureSheet_(ss, 'Occurrences', OCCURRENCE_HEADERS);
  var wordGrid = readGrid_(wordsSheet);
  var records = wordRecords_(wordGrid);
  var uploads = readUploads_(uploadsSheet);
  var occurrences = readOccurrences_(occurrencesSheet);
  var plan = planLegacyMigration_(records, uploads.map(function (row) {
    return row.id;
  }), occurrences);

  if (plan.uploads.length) {
    appendObjects_(uploadsSheet, plan.uploads, uploadPick_);
    formatUploadSheet_(uploadsSheet);
  }
  if (plan.occurrences.length) {
    appendObjects_(occurrencesSheet, plan.occurrences, occurrencePick_);
    formatOccurrenceSheet_(occurrencesSheet);
  }

  var stats = totalsFromOccurrences_(occurrences.concat(plan.occurrences));
  var dirty = writeWordTotals_(wordGrid.headers, records, stats);
  if (dirty) {
    writeWordBody_(wordsSheet, wordGrid.headers, records);
    formatWordSheet_(wordsSheet);
  }
  return { uploads: plan.uploads.length, occurrences: plan.occurrences.length };
}

function savePhoto_(ss, parsed, title, photoUrl) {
  var wordsSheet = getWordsSheet_(ss);
  var uploadsSheet = ensureSheet_(ss, 'Uploads', UPLOAD_HEADERS);
  var occurrencesSheet = ensureSheet_(ss, 'Occurrences', OCCURRENCE_HEADERS);
  var wordGrid = readGrid_(wordsSheet);
  requireColumns_(wordGrid.headers, ['Date', 'Time', 'German', 'English', 'Article', 'Example', 'Source', EXACT_HEADER, PHOTO_HEADER]);

  var tallied = tallyWords_(parsed && parsed.words);
  var now = new Date();
  var zone = tz_();
  var date = Utilities.formatDate(now, zone, 'yyyy-MM-dd');
  var time = Utilities.formatDate(now, zone, 'HH:mm:ss');
  var uploadId = newUploadId_(date, time);
  var description = clip_(parsed && parsed.description, 400);
  var found = tallied.length;

  var records = wordRecords_(wordGrid);
  var byKey = Object.create(null);
  records.forEach(function (row) {
    var key = row.german.toLowerCase();
    if (key && !byKey[key]) byKey[key] = row;
  });

  var added = 0;
  var fresh = [];
  tallied.forEach(function (item) {
    var key = item.german.toLowerCase();
    var prior = byKey[key];
    fresh.push({ uploadId: uploadId, german: item.german, count: item.times });
    if (!prior) {
      added++;
      var line = blankLine_(wordGrid.headers.length);
      putCell_(line, wordGrid.headers, 'Date', date);
      putCell_(line, wordGrid.headers, 'Time', time);
      putCell_(line, wordGrid.headers, 'German', item.german);
      putCell_(line, wordGrid.headers, 'English', item.english);
      putCell_(line, wordGrid.headers, 'Article', item.article);
      putCell_(line, wordGrid.headers, 'Example', item.example);
      putCell_(line, wordGrid.headers, 'Source', 'photo');
      var created = {
        german: item.german,
        english: item.english,
        article: item.article,
        example: item.example,
        source: 'photo',
        exact: 0,
        times: 0,
        line: line,
        isNew: true
      };
      records.push(created);
      byKey[key] = created;
      return;
    }
    if (!prior.english && item.english) putCell_(prior.line, wordGrid.headers, 'English', item.english);
    if (!prior.article && item.article) putCell_(prior.line, wordGrid.headers, 'Article', item.article);
    if (!prior.example && item.example) putCell_(prior.line, wordGrid.headers, 'Example', item.example);
    putCell_(prior.line, wordGrid.headers, 'Date', date);
    putCell_(prior.line, wordGrid.headers, 'Time', time);
    if (!String(cell_(prior.line, wordGrid.headers, 'Source') || '').trim()) {
      putCell_(prior.line, wordGrid.headers, 'Source', 'photo');
    }
  });

  if (found) {
    var stats = totalsFromOccurrences_(readOccurrences_(occurrencesSheet).concat(fresh));
    writeWordTotals_(wordGrid.headers, records, stats);
    writeWordBody_(wordsSheet, wordGrid.headers, records);
    formatWordSheet_(wordsSheet);
  }

  appendObjects_(uploadsSheet, [{
    id: uploadId,
    date: date,
    time: time,
    description: description,
    found: found,
    added: added,
    title: cleanTitle_(title),
    photo: photoUrl || ''
  }], uploadPick_);
  formatUploadSheet_(uploadsSheet);

  if (fresh.length) {
    appendObjects_(occurrencesSheet, fresh, occurrencePick_);
    formatOccurrenceSheet_(occurrencesSheet);
  }

  return { found: found, added: added, saved: found - added };
}

function saveLookupWord_(ss, item) {
  var wordsSheet = getWordsSheet_(ss);
  var wordGrid = readGrid_(wordsSheet);
  requireColumns_(wordGrid.headers, ['Date', 'Time', 'German', 'English', 'Article', 'Example', 'Source', EXACT_HEADER, PHOTO_HEADER]);

  var records = wordRecords_(wordGrid);
  var key = item.german.toLowerCase();
  var prior = null;
  var priorIndex = -1;
  for (var i = 0; i < records.length; i++) {
    if (records[i].german && records[i].german.toLowerCase() === key) {
      prior = records[i];
      priorIndex = i;
      break;
    }
  }
  if (prior) {
    var changed = false;
    if (!prior.english && item.english) {
      putCell_(prior.line, wordGrid.headers, 'English', item.english);
      prior.english = item.english;
      changed = true;
    }
    if (!prior.article && item.article) {
      putCell_(prior.line, wordGrid.headers, 'Article', item.article);
      prior.article = item.article;
      changed = true;
    }
    if (!prior.example && item.example) {
      putCell_(prior.line, wordGrid.headers, 'Example', item.example);
      prior.example = item.example;
      changed = true;
    }
    if (changed) {
      wordsSheet.getRange(priorIndex + 2, 1, 1, wordGrid.headers.length)
        .setValues([padLine_(prior.line, wordGrid.headers.length)]);
      flushSheet_();
    }
    return lookupResult_(prior, false);
  }

  var now = new Date();
  var zone = tz_();
  var line = blankLine_(wordGrid.headers.length);
  putCell_(line, wordGrid.headers, 'Date', Utilities.formatDate(now, zone, 'yyyy-MM-dd'));
  putCell_(line, wordGrid.headers, 'Time', Utilities.formatDate(now, zone, 'HH:mm:ss'));
  putCell_(line, wordGrid.headers, 'German', item.german);
  putCell_(line, wordGrid.headers, 'English', item.english);
  putCell_(line, wordGrid.headers, 'Article', item.article);
  putCell_(line, wordGrid.headers, 'Example', item.example);
  putCell_(line, wordGrid.headers, 'Source', 'lookup');
  putCell_(line, wordGrid.headers, EXACT_HEADER, 0);
  putCell_(line, wordGrid.headers, PHOTO_HEADER, 0);
  var start = Math.max(wordsSheet.getLastRow(), 1) + 1;
  wordsSheet.getRange(start, 1, 1, wordGrid.headers.length).setValues([padLine_(line, wordGrid.headers.length)]);
  flushSheet_();
  return lookupResult_({
    german: item.german,
    english: item.english,
    article: item.article,
    example: item.example,
    source: 'lookup',
    exact: 0,
    times: 0
  }, true);
}

function savedLookupForQuery_(ss, asked) {
  var split = splitLeadingArticle_(asked);
  var lemma = cleanLemma_(split.word);
  if (!lemma) return null;
  var key = lemma.toLowerCase();
  var records = wordRecords_(readGrid_(getWordsSheet_(ss)));
  for (var i = 0; i < records.length; i++) {
    if (records[i].german && records[i].german.toLowerCase() === key) {
      return lookupResult_(records[i], false);
    }
  }
  return null;
}

function lookupResult_(record, added) {
  var lookedUp = lookupWord_(record);
  return {
    added: !!added,
    german: record.german || '',
    article: record.article || '',
    english: record.english || '',
    example: record.example || '',
    total: lookedUp ? countNumber_(record.times) : storedCount_(record.times),
    uploads: lookedUp ? countNumber_(record.exact) : storedCount_(record.exact),
    seen: []
  };
}

function flushSheet_() {
  if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.flush) SpreadsheetApp.flush();
}

function getSpreadsheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('Open Apps Script from the German Word Tracker spreadsheet (Extensions, then Apps Script).');
  }
  return ss;
}

function getWordsSheet_(ss) {
  var sheet = ss.getSheetByName('Words');
  if (!sheet) {
    var sheets = ss.getSheets();
    if (sheets.length === 1 && sheets[0].getLastRow() === 0) {
      sheet = sheets[0];
      sheet.setName('Words');
    } else {
      sheet = ss.insertSheet('Words');
    }
  }
  ensureNamedHeaders_(sheet, HEADERS);
  return sheet;
}

function ensureSheet_(ss, name, headers) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  ensureNamedHeaders_(sheet, headers);
  return sheet;
}

function ensureNamedHeaders_(sheet, required) {
  var lastRow = sheet.getLastRow();
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  if (lastRow === 0) {
    writeHeaderRow_(sheet, required);
    return;
  }
  var header = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var names = header.map(function (cell) {
    return String(cell || '').trim().toLowerCase();
  });
  if (names.indexOf('german') === -1 && listHas_(required, 'german')) {
    sheet.insertRowsBefore(1, 1);
    writeHeaderRow_(sheet, required);
    return;
  }
  var merged = mergeHeaders_(header, required);
  if (!sameHeaders_(mergeHeaders_(header, []), merged)) {
    writeHeaderRow_(sheet, merged);
  } else {
    sheet.setFrozenRows(1);
  }
}

function writeHeaderRow_(sheet, headers) {
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  sheet.setFrozenRows(1);
}

function readGrid_(sheet) {
  var lastRow = sheet.getLastRow();
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  if (lastRow < 1) return { headers: [], lines: [] };
  var values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  return {
    headers: values[0].map(function (cell) {
      return String(cell == null ? '' : cell).trim();
    }),
    lines: values.slice(1).map(function (line) {
      return line.slice();
    })
  };
}

function wordRecords_(grid) {
  var headers = grid.headers || [];
  return (grid.lines || []).map(function (line) {
    var copy = line.slice();
    putCell_(copy, headers, 'Date', formatDateCell_(cell_(copy, headers, 'Date')));
    putCell_(copy, headers, 'Time', formatTimeCell_(cell_(copy, headers, 'Time')));
    return {
      line: copy,
      date: String(cell_(copy, headers, 'Date') || '').trim(),
      time: String(cell_(copy, headers, 'Time') || '').trim(),
      german: String(cell_(copy, headers, 'German') || '').trim(),
      english: String(cell_(copy, headers, 'English') || '').trim(),
      article: String(cell_(copy, headers, 'Article') || '').trim(),
      example: String(cell_(copy, headers, 'Example') || '').trim(),
      source: String(cell_(copy, headers, 'Source') || '').trim(),
      exact: countNumber_(cell_(copy, headers, EXACT_HEADER)),
      times: countNumber_(cell_(copy, headers, PHOTO_HEADER))
    };
  });
}

function readUploads_(sheet) {
  var grid = readGrid_(sheet);
  var rows = [];
  grid.lines.forEach(function (line) {
    var id = String(cell_(line, grid.headers, 'Upload ID') || '').trim();
    if (!id) return;
    rows.push({
      id: id,
      date: formatDateCell_(cell_(line, grid.headers, 'Date')),
      time: formatTimeCell_(cell_(line, grid.headers, 'Time')),
      description: String(cell_(line, grid.headers, 'Description') || '').trim(),
      found: countNumber_(cell_(line, grid.headers, 'Words found')),
      added: countNumber_(cell_(line, grid.headers, 'Words added')),
      title: String(cell_(line, grid.headers, 'Title') || '').trim(),
      photo: String(cell_(line, grid.headers, 'Photo') || '').trim()
    });
  });
  return rows;
}

function readOccurrences_(sheet) {
  var grid = readGrid_(sheet);
  var rows = [];
  grid.lines.forEach(function (line) {
    var uploadId = String(cell_(line, grid.headers, 'Upload ID') || '').trim();
    var german = String(cell_(line, grid.headers, 'German') || '').trim();
    if (!uploadId || !german) return;
    rows.push({
      uploadId: uploadId,
      german: german,
      count: occurrenceCount_(cell_(line, grid.headers, 'Count'))
    });
  });
  return rows;
}

function writeWordTotals_(headers, records, stats) {
  var dirty = false;
  (records || []).forEach(function (row) {
    if (!row.german) return;
    var stat = stats[row.german.toLowerCase()];
    if (!stat) return;
    if (row.exact === stat.uploads && row.times === stat.times && !row.isNew) return;
    putCell_(row.line, headers, EXACT_HEADER, stat.uploads);
    putCell_(row.line, headers, PHOTO_HEADER, stat.times);
    row.exact = stat.uploads;
    row.times = stat.times;
    dirty = true;
  });
  return dirty;
}

function writeWordBody_(sheet, headers, records) {
  var existing = [];
  var created = [];
  (records || []).forEach(function (row) {
    var line = padLine_(row.line, headers.length);
    if (row.isNew) created.push(line);
    else existing.push(line);
  });
  if (existing.length) {
    sheet.getRange(2, 1, existing.length, headers.length).setValues(existing);
  }
  if (created.length) {
    var start = existing.length + 2;
    sheet.getRange(start, 1, created.length, headers.length).setValues(created);
  }
}

function appendObjects_(sheet, objects, pick) {
  if (!objects || !objects.length) return;
  var width = Math.max(sheet.getLastColumn(), 1);
  var headers = sheet.getRange(1, 1, 1, width).getValues()[0].map(function (cell) {
    return String(cell || '').trim();
  });
  var values = objects.map(function (obj) {
    return headers.map(function (header) {
      return pick(obj, header.toLowerCase());
    });
  });
  var start = Math.max(sheet.getLastRow(), 1) + 1;
  sheet.getRange(start, 1, values.length, headers.length).setValues(values);
}

function uploadPick_(obj, key) {
  if (key === 'upload id') return obj.id;
  if (key === 'date') return obj.date || '';
  if (key === 'time') return obj.time || '';
  if (key === 'description') return obj.description || '';
  if (key === 'words found') return obj.found || 0;
  if (key === 'words added') return obj.added || 0;
  if (key === 'title') return obj.title || '';
  if (key === 'photo') return obj.photo || '';
  return '';
}

function occurrencePick_(obj, key) {
  if (key === 'upload id') return obj.uploadId;
  if (key === 'german') return obj.german;
  if (key === 'count') return obj.count;
  return '';
}

function getGameSheet_() {
  var sheet = ensureSheet_(getSpreadsheet_(), GAME_SHEET, GAME_HEADERS);
  formatGameSheet_(sheet);
  return sheet;
}

function appendGameRow_(sheet, row) {
  appendObjects_(sheet, [row], gameHistoryPick_);
  formatGameSheet_(sheet);
}

function readGameHistory_(sheet) {
  var grid = readGrid_(sheet);
  var rows = [];
  grid.lines.forEach(function (line) {
    var player = String(cell_(line, grid.headers, 'Player') || '').trim();
    if (!player) return;
    rows.push({
      date: formatDateCell_(cell_(line, grid.headers, 'Date')),
      time: formatTimeCell_(cell_(line, grid.headers, 'Time')),
      player: player,
      direction: String(cell_(line, grid.headers, 'Direction') || '').trim(),
      german: String(cell_(line, grid.headers, 'German') || '').trim(),
      english: String(cell_(line, grid.headers, 'English') || '').trim(),
      chosen: String(cell_(line, grid.headers, 'Chosen') || '').trim()
    });
  });
  return rows;
}

function gameHistoryPick_(obj, key) {
  if (key === 'date') return obj.date || '';
  if (key === 'time') return obj.time || '';
  if (key === 'player') return obj.player || '';
  if (key === 'direction') return obj.direction || '';
  if (key === 'german') return obj.german || '';
  if (key === 'english') return obj.english || '';
  if (key === 'chosen') return obj.chosen || '';
  return '';
}

function formatGameSheet_(sheet) {
  formatColumns_(sheet, [
    ['Date', '@'],
    ['Time', '@']
  ]);
}

function playerKnown_(rows, player) {
  return !!savedPlayerName_(rows, player);
}

function savedPlayerName_(rows, player) {
  var want = String(player || '').trim().toLowerCase();
  if (!want) return '';
  for (var i = 0; i < (rows || []).length; i++) {
    if (String(rows[i].player || '').trim().toLowerCase() === want) return rows[i].player;
  }
  return '';
}

function gameMissesForPlayer_(rows, player) {
  var want = String(player || '').trim().toLowerCase();
  return (rows || []).filter(function (row) {
    return String(row.player || '').trim().toLowerCase() === want && row.german && row.english && row.direction;
  }).map(function (row) {
    return {
      german: row.german,
      english: row.english,
      direction: row.direction,
      chosen: row.chosen || ''
    };
  });
}

function cleanPlayerName_(raw) {
  var text = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return clip_(text, 40);
}

function cleanGameMiss_(miss) {
  if (!miss || typeof miss !== 'object') return null;
  var direction = String(miss.direction || '').trim();
  var german = String(miss.german || '').trim();
  var english = String(miss.english || '').trim();
  if (direction !== 'de-en' && direction !== 'en-de') return null;
  if (!german || !english) return null;
  return {
    direction: direction,
    german: clip_(german, 60),
    english: clip_(english, 200),
    chosen: clip_(miss.chosen || '', 200)
  };
}

function gameDate_() {
  return Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd');
}

function gameTime_() {
  return Utilities.formatDate(new Date(), tz_(), 'HH:mm:ss');
}

function formatWordSheet_(sheet) {
  formatColumns_(sheet, [
    ['Date', '@'],
    ['Time', '@'],
    [EXACT_HEADER, '0'],
    [PHOTO_HEADER, '0']
  ]);
}

function formatUploadSheet_(sheet) {
  formatColumns_(sheet, [
    ['Date', '@'],
    ['Time', '@']
  ]);
}

function formatOccurrenceSheet_(sheet) {
  formatColumns_(sheet, [
    ['Count', '0']
  ]);
}

function formatColumns_(sheet, pairs) {
  var last = sheet.getLastRow();
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  if (last < 2) return;
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var rows = last - 1;
  pairs.forEach(function (pair) {
    var index = colIndex_(headers, pair[0]);
    if (index < 0) return;
    sheet.getRange(2, index + 1, rows, 1).setNumberFormat(pair[1]);
  });
}

function requireColumns_(headers, names) {
  names.forEach(function (name) {
    if (colIndex_(headers, name) < 0) {
      throw new Error('The Words sheet is missing a ' + name + ' column.');
    }
  });
}

function newUploadId_(date, time) {
  var uuid = Utilities.getUuid().replace(/-/g, '').slice(0, 8);
  return 'up-' + date + '-' + String(time).replace(/:/g, '') + '-' + uuid;
}

function callGemini_(blob) {
  var mime = blob.getContentType() || 'image/jpeg';
  var raw = callGeminiRaw_([
    { text: EXTRACTION_PROMPT },
    { inline_data: { mime_type: mime, data: Utilities.base64Encode(blob.getBytes()) } }
  ], RESPONSE_SCHEMA, 'LOW');
  return parseGeminiResponse_(raw);
}

function callGeminiLookup_(query) {
  var lastError = null;
  for (var attempt = 0; attempt < 2; attempt++) {
    try {
      var raw = callGeminiRaw_([{ text: lookupPrompt_(query) }], LOOKUP_SCHEMA, 'MINIMAL');
      return parseLookupResponse_(raw);
    } catch (error) {
      lastError = error;
      if (/busy|quota|rate limit/i.test(String(error && error.message || ''))) throw error;
    }
  }
  throw lastError || new Error('Could not look up that word.');
}

function callGeminiRaw_(parts, schema, thinkingLevel) {
  var apiKey = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
  if (!apiKey) {
    throw new Error('Add GEMINI_API_KEY in Apps Script: Project settings, then Script properties.');
  }

  var body = {
    contents: [{
      role: 'user',
      parts: parts
    }],
    generationConfig: {
      temperature: 0,
      responseMimeType: 'application/json',
      responseSchema: schema,
      thinkingConfig: { thinkingLevel: thinkingLevel || 'MINIMAL' }
    }
  };

  var models = geminiModels_();
  var lastStatus = 0;
  var lastRaw = '';
  for (var m = 0; m < models.length; m++) {
    for (var attempt = 0; attempt < 2; attempt++) {
      var result = fetchGemini_(models[m], apiKey, body);
      lastStatus = result.status;
      lastRaw = result.raw;
      if (result.status === 200) return result.raw;
      if (!retryableGeminiStatus_(result.status, result.raw)) break;
      if (attempt === 0) Utilities.sleep(1200);
    }
  }
  throw new Error(geminiHttpError_(lastStatus, lastRaw));
}

function geminiModels_() {
  var models = [MODEL];
  if (FALLBACK_MODEL && FALLBACK_MODEL !== MODEL) models.push(FALLBACK_MODEL);
  return models;
}

function fetchGemini_(model, apiKey, body) {
  var url = 'https://generativelanguage.googleapis.com/v1beta/models/'
    + encodeURIComponent(model)
    + ':generateContent';
  var res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-goog-api-key': apiKey },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  return { status: res.getResponseCode(), raw: res.getContentText() };
}

function retryableGeminiStatus_(status, raw) {
  if (status === 500 || status === 503) return true;
  if (status !== 429) return false;
  return !dailyGeminiQuota_(raw);
}

function dailyGeminiQuota_(raw) {
  return /PerDay|per day|daily/i.test(String(raw || ''));
}

function geminiHttpError_(status, raw) {
  if (status === 503 || status === 500) return 'Gemini is busy right now. Try again in a moment.';
  if (status === 429 && dailyGeminiQuota_(raw)) {
    return 'The free daily Gemini quota is used up. Try again tomorrow.';
  }
  if (status === 429) return 'Gemini rate limit reached. Wait a minute and try again.';
  return 'Gemini request failed (' + status + '). ' + shortGeminiError_(raw);
}

function dataUrlToBlob_(dataUrl) {
  var match = String(dataUrl || '').match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) throw new Error('That photo could not be read. Try another picture.');

  var mime = match[1].toLowerCase();
  if (mime === 'image/jpg') mime = 'image/jpeg';
  if (mime !== 'image/jpeg' && mime !== 'image/png' && mime !== 'image/webp' && mime !== 'image/gif') {
    throw new Error('Use a JPEG, PNG, WebP, or GIF photo.');
  }

  var bytes = Utilities.base64Decode(match[2].replace(/\s/g, ''));
  if (!bytes.length) throw new Error('That photo was empty. Try another picture.');
  return Utilities.newBlob(bytes, mime, 'german-word-' + Date.now() + '.jpg');
}

function prepareWords_(items, existingKeys) {
  return applySightings_(tallyWords_(items), existingKeys);
}

function tallyWords_(items) {
  var order = [];
  var byKey = Object.create(null);
  (items || []).forEach(function (item) {
    if (!item || typeof item !== 'object') return;
    var split = splitLeadingArticle_(item.word || item.german || '');
    var german = cleanLemma_(split.word);
    if (!german) return;
    var article = cleanArticle_(item.article) || split.article;
    if (article) german = articleCapital_(german);
    var key = german.toLowerCase();
    if (!byKey[key]) {
      byKey[key] = {
        german: german,
        english: '',
        article: article,
        example: '',
        items: 0,
        maxCount: 0
      };
      order.push(byKey[key]);
    }
    var entry = byKey[key];
    entry.items += 1;
    entry.maxCount = Math.max(entry.maxCount, statedCount_(item.count));
    if (!entry.english) entry.english = clip_(item.gloss || item.english || '', 200);
    if (!entry.article && article) entry.article = article;
    if (!entry.example) entry.example = clip_(item.example || '', 300);
  });
  return order.map(function (entry) {
    return {
      german: entry.german,
      english: entry.english,
      article: entry.article,
      example: entry.example,
      times: Math.max(entry.items, entry.maxCount)
    };
  });
}

function applySightings_(tallied, existingKeys) {
  var existing = Object.create(null);
  Object.keys(existingKeys || {}).forEach(function (name) {
    var key = String(name).trim().toLowerCase();
    if (!key) return;
    var prior = existingKeys[name];
    existing[key] = prior && typeof prior === 'object'
      ? { exact: countNumber_(prior.exact), times: countNumber_(prior.times) }
      : { exact: 0, times: 0 };
  });

  var added = 0;
  var updated = 0;
  var rows = (tallied || []).map(function (item) {
    var prior = existing[item.german.toLowerCase()];
    var isNew = !prior;
    if (isNew) added++;
    else updated++;
    return {
      german: item.german,
      english: item.english,
      article: item.article,
      example: item.example,
      exact: (isNew ? 0 : baselineCount_(prior.exact)) + 1,
      times: (isNew ? 0 : baselineCount_(prior.times)) + item.times,
      isNew: isNew
    };
  });
  return { found: rows.length, added: added, updated: updated, skipped: 0, rows: rows };
}

function planLegacyMigration_(wordRows, uploadIds, occurrencePairs) {
  var takenWords = Object.create(null);
  (occurrencePairs || []).forEach(function (pair) {
    var german = String(pair && pair.german || '').trim().toLowerCase();
    if (german) takenWords[german] = true;
  });
  var knownUploads = Object.create(null);
  (uploadIds || []).forEach(function (id) {
    if (id) knownUploads[String(id)] = true;
  });

  var groups = Object.create(null);
  var order = [];
  (wordRows || []).forEach(function (row) {
    var german = String(row && row.german || '').trim();
    if (!german) return;
    var source = String(row.source || '').trim().toLowerCase();
    if (source && source !== 'photo') return;
    var key = german.toLowerCase();
    if (takenWords[key]) return;
    var date = String(row.date || '').trim();
    var time = String(row.time || '').trim();
    var stamp = date + '\t' + time;
    if (!groups[stamp]) {
      groups[stamp] = { date: date, time: time, words: [] };
      order.push(groups[stamp]);
    }
    groups[stamp].words.push({
      german: german,
      count: storedPositive_(row.times, 1)
    });
    takenWords[key] = true;
  });

  var uploads = [];
  var occurrences = [];
  order.forEach(function (group) {
    var id = legacyUploadId_(group.date, group.time);
    if (!knownUploads[id]) {
      uploads.push({
        id: id,
        date: group.date,
        time: group.time,
        description: '',
        found: group.words.length,
        added: 0,
        title: '',
        photo: ''
      });
      knownUploads[id] = true;
    }
    group.words.forEach(function (word) {
      occurrences.push({ uploadId: id, german: word.german, count: word.count });
    });
  });
  return { uploads: uploads, occurrences: occurrences };
}

function legacyUploadId_(date, time) {
  var day = String(date || '').trim() || 'nodate';
  var clock = String(time || '').trim().replace(/:/g, '') || 'notime';
  return 'import-' + day + '-' + clock;
}

function buildViews_(wordRows, uploadRows, occurrenceRows) {
  var wordByKey = Object.create(null);
  (wordRows || []).forEach(function (row) {
    var german = String(row && row.german || '').trim();
    if (!german) return;
    var key = german.toLowerCase();
    if (!wordByKey[key]) wordByKey[key] = row;
  });

  var uploadById = Object.create(null);
  (uploadRows || []).forEach(function (row) {
    if (row && row.id) uploadById[String(row.id)] = row;
  });

  var occByUpload = Object.create(null);
  var occByWord = Object.create(null);
  (occurrenceRows || []).forEach(function (row) {
    if (!row || !row.uploadId || !row.german) return;
    var uploadKey = String(row.uploadId);
    var wordKey = String(row.german).trim().toLowerCase();
    if (!occByUpload[uploadKey]) occByUpload[uploadKey] = [];
    occByUpload[uploadKey].push(row);
    if (!occByWord[wordKey]) occByWord[wordKey] = [];
    occByWord[wordKey].push(row);
  });

  var uploads = (uploadRows || []).filter(function (row) {
    return row && row.id;
  }).map(function (row) {
    var occs = occByUpload[String(row.id)] || [];
    var words = occs.map(function (occ) {
      var word = wordByKey[String(occ.german).trim().toLowerCase()] || {};
      return {
        german: word.german || String(occ.german).trim(),
        article: word.article || '',
        english: word.english || '',
        example: word.example || '',
        count: occurrenceCount_(occ.count)
      };
    });
    words.sort(function (a, b) {
      return String(a.german).localeCompare(String(b.german), 'de');
    });
    return {
      id: String(row.id),
      date: row.date || '',
      time: row.time || '',
      title: row.title || '',
      description: row.description || '',
      found: countNumber_(row.found),
      added: countNumber_(row.added),
      photo: row.photo || '',
      words: words
    };
  });
  uploads.sort(compareUploadsDesc_);

  var words = [];
  Object.keys(wordByKey).forEach(function (key) {
    var word = wordByKey[key];
    var occs = occByWord[key] || [];
    var total = 0;
    var seen = [];
    if (occs.length) {
      occs.forEach(function (occ) {
        var count = occurrenceCount_(occ.count);
        total += count;
        var upload = uploadById[String(occ.uploadId)] || {};
        seen.push({
          id: String(occ.uploadId),
          date: upload.date || '',
          time: upload.time || '',
          title: upload.title || '',
          description: upload.description || '',
          count: count
        });
      });
      seen.sort(compareUploadsDesc_);
    } else {
      total = lookupWord_(word) ? countNumber_(word.times) : storedCount_(word.times);
    }
    words.push({
      german: word.german,
      article: word.article || '',
      english: word.english || '',
      example: word.example || '',
      total: total,
      uploads: occs.length ? occs.length : (lookupWord_(word) ? countNumber_(word.exact) : storedCount_(word.exact)),
      seen: seen
    });
  });
  words.sort(compareWords_);
  return { uploads: uploads, words: words };
}

function totalsFromOccurrences_(occurrences) {
  var stats = Object.create(null);
  (occurrences || []).forEach(function (row) {
    var key = String(row && row.german || '').trim().toLowerCase();
    if (!key) return;
    if (!stats[key]) stats[key] = { uploads: 0, times: 0 };
    stats[key].uploads += 1;
    stats[key].times += occurrenceCount_(row.count);
  });
  return stats;
}

function compareWords_(a, b) {
  var byTotal = (b.total || 0) - (a.total || 0);
  if (byTotal) return byTotal;
  return String(a.german || '').localeCompare(String(b.german || ''), 'de');
}

function compareUploadsDesc_(a, b) {
  var aDate = String(a.date || '');
  var bDate = String(b.date || '');
  if (aDate !== bDate) return aDate < bDate ? 1 : -1;
  var aTime = String(a.time || '');
  var bTime = String(b.time || '');
  if (aTime !== bTime) return aTime < bTime ? 1 : -1;
  return String(a.id || '').localeCompare(String(b.id || ''));
}

function mergeHeaders_(existing, required) {
  var header = (existing || []).map(function (cell) {
    return String(cell == null ? '' : cell).trim();
  });
  var end = 0;
  for (var i = 0; i < header.length; i++) {
    if (header[i]) end = i + 1;
  }
  header = header.slice(0, end);
  var names = header.map(function (name) {
    return name.toLowerCase();
  });
  (required || []).forEach(function (name) {
    var key = String(name).toLowerCase();
    if (names.indexOf(key) === -1) {
      header.push(name);
      names.push(key);
    }
  });
  return header;
}

function sameHeaders_(left, right) {
  if (left.length !== right.length) return false;
  for (var i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function listHas_(names, want) {
  var key = String(want).toLowerCase();
  for (var i = 0; i < names.length; i++) {
    if (String(names[i]).toLowerCase() === key) return true;
  }
  return false;
}

function colIndex_(headers, name) {
  var want = String(name || '').toLowerCase();
  var list = headers || [];
  for (var i = 0; i < list.length; i++) {
    if (String(list[i] || '').trim().toLowerCase() === want) return i;
  }
  return -1;
}

function cell_(line, headers, name) {
  var index = colIndex_(headers, name);
  if (index < 0 || !line) return '';
  return line[index];
}

function putCell_(line, headers, name, value) {
  var index = colIndex_(headers, name);
  if (index < 0 || !line) return;
  while (line.length <= index) line.push('');
  line[index] = value;
}

function padLine_(line, width) {
  var out = (line || []).slice();
  while (out.length < width) out.push('');
  if (out.length > width) out.length = width;
  return out;
}

function blankLine_(width) {
  var line = [];
  for (var i = 0; i < width; i++) line.push('');
  return line;
}

function statedCount_(value) {
  var n = parseInt(value, 10);
  if (isNaN(n) || n < 1) return 1;
  if (n > 500) return 500;
  return n;
}

function occurrenceCount_(value) {
  return storedPositive_(value, 1);
}

function storedPositive_(value, fallback) {
  var n = parseInt(value, 10);
  if (isNaN(n) || n < 1) return fallback;
  return n;
}

function countNumber_(value) {
  if (isBlankCount_(value) || value === true || value === false) return 0;
  var n = parseInt(value, 10);
  if (isNaN(n) || n < 0) return 0;
  return n;
}

function baselineCount_(stored) {
  return stored > 0 ? stored : 1;
}

function storedCount_(value) {
  var n = countNumber_(value);
  return n > 0 ? n : 1;
}

function isBlankCount_(value) {
  return value === '' || value == null;
}

function splitLeadingArticle_(raw) {
  var match = String(raw == null ? '' : raw).trim().match(/^(der|die|das)\s+(.+)$/i);
  if (!match) return { article: '', word: raw };
  return { article: match[1].toLowerCase(), word: match[2] };
}

function cleanLemma_(raw) {
  var s = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  s = s.replace(/^(?:der|die|das|ein|eine|einen|einem|einer|eines)\s+/i, '');
  s = s.replace(/^[^A-Za-zÄÖÜäöüß]+/, '').replace(/[^A-Za-zÄÖÜäöüß]+$/, '').trim();
  if (!s || s.length > 60) return '';
  if (s.split(' ').length > 3) return '';
  if (/^(?:der|die|das|ein|eine|einen|einem|einer|eines)$/i.test(s)) return '';
  if (!/[A-Za-zÄÖÜäöüß]/.test(s)) return '';
  return s;
}

function cleanArticle_(raw) {
  var article = String(raw == null ? '' : raw).trim().toLowerCase();
  if (article === 'der' || article === 'die' || article === 'das') return article;
  return '';
}

function articleCapital_(german) {
  return german.charAt(0).toLocaleUpperCase('de-DE') + german.slice(1);
}

function fileIdFromPhoto_(value) {
  var text = String(value == null ? '' : value).trim();
  if (!text) return '';
  var match = text.match(/\/d\/([a-zA-Z0-9_-]+)/) || text.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (match) return match[1];
  if (/^[a-zA-Z0-9_-]{20,}$/.test(text)) return text;
  return '';
}

function photoFileName_(title) {
  var name = String(title || 'photo').replace(/[\\/:*?"<>|]/g, '-').trim();
  if (!name) name = 'photo';
  return name + '.jpg';
}

function cleanTitle_(raw) {
  var text = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return clip_(text, 80);
}

function requireCapturePassword_(password) {
  if (String(password == null ? '' : password) !== CAPTURE_PASSWORD) {
    throw new Error('Wrong password.');
  }
}

function cleanLookupQuery_(raw) {
  var text = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!text || text.length > 60) return '';
  return text;
}

function lookupPrompt_(query) {
  return [
    'Look up this vocabulary item for a German learner: ' + JSON.stringify(String(query || '')),
    'Rules:',
    '- If the input is German, keep that word. If the input is English, give the German equivalent.',
    '- word: dictionary form. Nouns in nominative singular. Verbs as infinitives. Adjectives in their base form.',
    '- Do not put an article in word. For a noun, put der, die, or das in article. Otherwise leave article empty.',
    '- gloss: a short English translation.',
    '- example: one short, simple German sentence that uses the word.',
    '- If this is not a German word and not an English word with a German equivalent, return an empty word and an empty gloss.',
    'Use the JSON schema. Do not add any other text.'
  ].join('\n');
}

function lookupItem_(parsed, asked) {
  var split = splitLeadingArticle_(parsed && (parsed.word || parsed.german) || '');
  var german = cleanLemma_(split.word);
  var article = cleanArticle_(parsed && parsed.article) || split.article;
  if (!german && asked) {
    var askedSplit = splitLeadingArticle_(asked);
    german = cleanLemma_(askedSplit.word);
    if (!article) article = askedSplit.article;
  }
  if (article && german) german = articleCapital_(german);
  return {
    german: german,
    english: clip_(parsed && (parsed.gloss || parsed.english) || '', 200),
    article: article,
    example: clip_(parsed && parsed.example || '', 300)
  };
}

function lookupWord_(word) {
  return String(word && word.source || '').trim().toLowerCase() === 'lookup';
}

function clip_(raw, max) {
  var text = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return text.slice(0, max - 1).trim() + '…';
}

function describeResult_(result) {
  var found = result && result.found ? result.found : 0;
  var added = result && result.added ? result.added : 0;
  var saved = 0;
  if (result && result.saved != null) saved = result.saved;
  else if (result && result.updated != null) saved = result.updated;
  else saved = found > added ? found - added : 0;
  if (!found) return 'No German words in this photo.';
  if (added && saved) return 'Added ' + added + '. Already saved ' + saved + '.';
  if (added) return 'Added ' + added + '.';
  if (saved) return 'Already saved ' + saved + '.';
  return 'No German words in this photo.';
}

function foldText_(value) {
  var text = String(value == null ? '' : value).toLowerCase();
  text = text.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  text = text.replace(/ae/g, 'a').replace(/oe/g, 'o').replace(/ue/g, 'u').replace(/ss/g, 's');
  return text;
}

function matchesQuery_(query, parts) {
  var needle = foldText_(query).trim();
  if (!needle) return true;
  return foldText_((parts || []).join(' ')).indexOf(needle) !== -1;
}

function parseGeminiResponse_(raw) {
  var parsed = parseGeminiJson_(
    raw,
    'Gemini blocked this photo',
    'Gemini returned no reading of this photo. Try a closer, sharper picture.',
    'Gemini returned words in an unexpected shape. Try the photo again.'
  );
  if (Array.isArray(parsed)) return { description: '', words: parsed };
  if (parsed && Array.isArray(parsed.words)) {
    return {
      description: clip_(parsed.description || '', 400),
      words: parsed.words
    };
  }
  return { description: '', words: [] };
}

function parseLookupResponse_(raw) {
  var parsed = parseGeminiJson_(
    raw,
    'Gemini blocked this lookup',
    'Gemini returned no lookup for that word.',
    'Gemini returned a lookup in an unexpected shape.'
  );
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Gemini returned a lookup in an unexpected shape.');
  }
  return {
    word: String(parsed.word || parsed.german || '').trim(),
    gloss: String(parsed.gloss || parsed.english || '').trim(),
    article: String(parsed.article || '').trim(),
    example: String(parsed.example || '').trim()
  };
}

function parseGeminiJson_(raw, blockedPrefix, emptyMessage, shapeMessage) {
  var data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    throw new Error('Gemini returned something that was not JSON.');
  }

  var text = geminiText_(data);
  if (!text) {
    var blocked = data.promptFeedback && data.promptFeedback.blockReason;
    var reason = data.error && data.error.message;
    throw new Error(blocked
      ? blockedPrefix + ' (' + blocked + ').' + (blockedPrefix.indexOf('photo') !== -1 ? ' Try another picture.' : '')
      : (reason ? clip_(reason, 240) : emptyMessage));
  }

  try {
    return JSON.parse(extractJsonPayload_(text));
  } catch (e) {
    throw new Error(shapeMessage);
  }
}

function extractJsonPayload_(text) {
  var stripped = stripFences_(text);
  try {
    JSON.parse(stripped);
    return stripped;
  } catch (ignore) {}
  for (var i = 0; i < stripped.length; i++) {
    var ch = stripped.charAt(i);
    if (ch !== '{' && ch !== '[') continue;
    var slice = stripped.slice(i);
    var end = ch === '{' ? slice.lastIndexOf('}') : slice.lastIndexOf(']');
    if (end < 0) continue;
    var candidate = slice.slice(0, end + 1);
    try {
      JSON.parse(candidate);
      return candidate;
    } catch (ignore2) {}
  }
  return stripped;
}

function geminiText_(data) {
  var candidate = data && data.candidates && data.candidates[0];
  var parts = candidate && candidate.content && candidate.content.parts;
  var text = '';
  (parts || []).forEach(function (part) {
    if (!part || !part.text || part.thought) return;
    text += part.text;
  });
  return text;
}

function stripFences_(text) {
  return String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
}

function shortGeminiError_(raw) {
  var message = '';
  try {
    var data = JSON.parse(raw);
    message = data && data.error && data.error.message ? String(data.error.message) : '';
  } catch (e) {
    message = String(raw || '');
  }
  return clip_(message || 'No details from Gemini.', 240);
}

function newestFirst_(rows) {
  var groups = [];
  var current = null;
  rows.forEach(function (row) {
    var stamp = row.date + ' ' + row.time;
    if (!current || current.stamp !== stamp) {
      current = { stamp: stamp, items: [] };
      groups.push(current);
    }
    current.items.push(row);
  });
  var out = [];
  for (var i = groups.length - 1; i >= 0; i--) {
    groups[i].items.forEach(function (item) { out.push(item); });
  }
  return out;
}

function formatDateCell_(value) {
  if (isDate_(value)) return Utilities.formatDate(value, tz_(), 'yyyy-MM-dd');
  return String(value == null ? '' : value).trim();
}

function formatTimeCell_(value) {
  if (isDate_(value)) return Utilities.formatDate(value, tz_(), 'HH:mm:ss');
  var text = String(value == null ? '' : value).trim();
  var match = text.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return text;
  var hh = ('0' + match[1]).slice(-2);
  var ss = match[3] ? ':' + match[3] : '';
  return hh + ':' + match[2] + ss;
}

function isDate_(value) {
  return Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime());
}

function tz_() {
  return Session.getScriptTimeZone() || 'Europe/Berlin';
}

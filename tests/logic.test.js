const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const code = fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8');
const context = { console, Object, String, Array, JSON, Date, Math, encodeURIComponent, parseInt, isNaN };
vm.createContext(context);
vm.runInContext(code, context);

const {
  cleanLemma_,
  cleanArticle_,
  prepareWords_,
  parseGeminiResponse_,
  newestFirst_,
  stripFences_,
  shortGeminiError_,
  formatTimeCell_,
  planLegacyMigration_,
  buildViews_,
  totalsFromOccurrences_,
  foldText_,
  matchesQuery_,
  describeResult_,
  mergeHeaders_,
  wordRecords_,
  cleanTitle_,
  uploadPick_,
  gameHistoryPick_,
  gameMissesForPlayer_,
  cleanPlayerName_,
  cleanGameMiss_,
  GAME_HEADERS,
  fileIdFromPhoto_,
  photoFileName_,
  requireCapturePassword_,
  cleanLookupQuery_,
  lookupItem_,
  lookupWord_,
  parseLookupResponse_,
  geminiModels_,
  retryableGeminiStatus_,
  geminiHttpError_,
  HEADERS,
  EXACT_HEADER,
  PHOTO_HEADER
} = context;

function test(name, fn) {
  try {
    fn();
    console.log('ok  ' + name);
  } catch (error) {
    console.error('FAIL ' + name);
    console.error(error);
    process.exitCode = 1;
  }
}

test('strips articles, punctuation, and lone articles', () => {
  assert.strictEqual(cleanLemma_('  das Auto! '), 'Auto');
  assert.strictEqual(cleanLemma_('der'), '');
  assert.strictEqual(cleanLemma_('eine'), '');
  assert.strictEqual(cleanLemma_('123'), '');
  assert.strictEqual(cleanLemma_('...'), '');
});

test('keeps umlauts and short phrases', () => {
  assert.strictEqual(cleanLemma_('Straße'), 'Straße');
  assert.strictEqual(cleanLemma_('gute Nacht'), 'gute Nacht');
  assert.strictEqual(cleanLemma_('one two three four'), '');
});

test('article is only der die das', () => {
  assert.strictEqual(cleanArticle_('Das'), 'das');
  assert.strictEqual(cleanArticle_('ein'), '');
  assert.strictEqual(cleanArticle_('the'), '');
});

test('keeps one row and counts repeats inside a photo', () => {
  const result = prepareWords_([
    { word: 'das haus', gloss: 'house', article: '', example: 'Das Haus ist alt.' },
    { word: 'Haus', gloss: 'house again', article: 'der' },
    { word: 'laufen', gloss: 'to run', article: 'die', example: 'Ich laufe.' },
    { word: 'der', gloss: 'the' },
    null
  ], {});

  assert.strictEqual(result.found, 2);
  assert.strictEqual(result.added, 2);
  assert.strictEqual(result.updated, 0);
  assert.strictEqual(JSON.stringify(result.rows.map((row) => row.german)), JSON.stringify(['Haus', 'Laufen']));
  assert.strictEqual(result.rows[0].article, 'das');
  assert.strictEqual(result.rows[0].english, 'house');
  assert.strictEqual(result.rows[0].example, 'Das Haus ist alt.');
  assert.strictEqual(result.rows[0].exact, 1);
  assert.strictEqual(result.rows[0].times, 2);
  assert.strictEqual(result.rows[1].article, 'die');
  assert.strictEqual(result.rows[1].exact, 1);
  assert.strictEqual(result.rows[1].times, 1);
});

test('erledigen grows by one photo and by the copies inside the photo', () => {
  const first = prepareWords_([
    { word: 'erledigen', gloss: 'to take care of', count: 1 }
  ], {});
  assert.strictEqual(first.added, 1);
  assert.strictEqual(first.rows[0].exact, 1);
  assert.strictEqual(first.rows[0].times, 1);

  const second = prepareWords_([
    { word: 'erledigen', gloss: 'to take care of', count: 3 }
  ], { erledigen: { exact: first.rows[0].exact, times: first.rows[0].times } });
  assert.strictEqual(second.added, 0);
  assert.strictEqual(second.updated, 1);
  assert.strictEqual(second.rows[0].exact, 2);
  assert.strictEqual(second.rows[0].times, 4);
});

test('three separate mentions in the next photo also total 4', () => {
  const result = prepareWords_([
    { word: 'erledigen' },
    { word: 'Erledigen' },
    { word: 'erledigen' }
  ], { erledigen: { exact: 1, times: 1 } });
  assert.strictEqual(result.rows[0].exact, 2);
  assert.strictEqual(result.rows[0].times, 4);
});

test('a repeated count on one word is not multiplied', () => {
  const result = prepareWords_([
    { word: 'erledigen', count: 3 },
    { word: 'erledigen', count: 3 },
    { word: 'erledigen', count: 3 }
  ], {});
  assert.strictEqual(result.found, 1);
  assert.strictEqual(result.rows[0].exact, 1);
  assert.strictEqual(result.rows[0].times, 3);
});

test('a word already saved with blank counts starts from one sighting', () => {
  const result = prepareWords_([{ word: 'Haus', gloss: 'house' }], { Haus: true });
  assert.strictEqual(result.added, 0);
  assert.strictEqual(result.updated, 1);
  assert.strictEqual(result.rows[0].exact, 2);
  assert.strictEqual(result.rows[0].times, 2);
});

test('parses Gemini JSON, skips thoughts, and reads fenced text', () => {
  const direct = JSON.stringify({
    candidates: [{
      content: {
        parts: [
          { thought: true, text: 'looking at the photo' },
          { text: '{"description":"A handwritten vocabulary list on lined paper.","words":[{"word":"Hund","gloss":"dog","article":"der","example":"Der Hund schläft.","count":2}]}' }
        ]
      }
    }]
  });
  const parsed = parseGeminiResponse_(direct);
  assert.strictEqual(parsed.description, 'A handwritten vocabulary list on lined paper.');
  assert.strictEqual(
    JSON.stringify(parsed.words),
    JSON.stringify([{ word: 'Hund', gloss: 'dog', article: 'der', example: 'Der Hund schläft.', count: 2 }])
  );

  const fenced = JSON.stringify({
    candidates: [{
      content: { parts: [{ text: '```json\n[{"word":"Katze","gloss":"cat"}]\n```' }] }
    }]
  });
  assert.strictEqual(
    JSON.stringify(parseGeminiResponse_(fenced)),
    JSON.stringify({ description: '', words: [{ word: 'Katze', gloss: 'cat' }] })
  );
  assert.strictEqual(stripFences_('```json\n[]\n```'), '[]');
});

test('reports a blocked photo and a Gemini error body', () => {
  assert.throws(
    () => parseGeminiResponse_(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } })),
    /blocked this photo \(SAFETY\)/
  );
  assert.strictEqual(
    shortGeminiError_(JSON.stringify({ error: { message: 'API key not valid' } })),
    'API key not valid'
  );
});

test('newest photo stays in reading order and comes first', () => {
  const rows = newestFirst_([
    { date: '2026-12-01', time: '10:00:00', german: 'alt' },
    { date: '2026-12-01', time: '10:00:00', german: 'neu' },
    { date: '2026-12-05', time: '22:01:00', german: 'Haus' },
    { date: '2026-12-05', time: '22:01:00', german: 'Auto' }
  ]);
  assert.strictEqual(JSON.stringify(rows.map((row) => row.german)), JSON.stringify(['Haus', 'Auto', 'alt', 'neu']));
});

test('pads a time that Sheets stored without a leading zero', () => {
  assert.strictEqual(formatTimeCell_('9:05'), '09:05');
  assert.strictEqual(formatTimeCell_('09:05:03'), '09:05:03');
  assert.strictEqual(formatTimeCell_('evening'), 'evening');
});

test('status counts every sighting, including words already saved', () => {
  assert.strictEqual(describeResult_({ found: 5, added: 3, saved: 2 }), 'Added 3. Already saved 2.');
  assert.strictEqual(describeResult_({ found: 3, added: 3, saved: 0 }), 'Added 3.');
  assert.strictEqual(describeResult_({ found: 2, added: 0, saved: 2 }), 'Already saved 2.');
  assert.strictEqual(describeResult_({ found: 1, added: 0, updated: 1 }), 'Already saved 1.');
  assert.strictEqual(describeResult_({ found: 0, added: 0, saved: 0 }), 'No German words in this photo.');
});

test('keeps existing column order and appends only missing headers', () => {
  const reordered = ['German', 'Date', 'Time', 'English', 'Article', 'Example', 'Source', EXACT_HEADER, PHOTO_HEADER];
  assert.strictEqual(JSON.stringify(mergeHeaders_(reordered, HEADERS)), JSON.stringify(reordered));
  const seven = ['Date', 'Time', 'German', 'English', 'Article', 'Example', 'Source'];
  assert.strictEqual(
    JSON.stringify(mergeHeaders_(seven, HEADERS)),
    JSON.stringify(seven.concat([EXACT_HEADER, PHOTO_HEADER]))
  );
});

test('reads a word row by header name and pads a short time', () => {
  const row = wordRecords_({
    headers: HEADERS,
    lines: [['2026-12-01', '9:05', 'Haus', 'house', 'das', 'Das Haus.', 'photo', '', 4]]
  })[0];
  assert.strictEqual(row.time, '09:05');
  assert.strictEqual(row.line[1], '09:05');
  assert.strictEqual(row.german, 'Haus');
  assert.strictEqual(row.exact, 0);
  assert.strictEqual(row.times, 4);
});

test('groups older photo rows by date and time once', () => {
  const rows = [
    { date: '2026-12-01', time: '10:00:00', german: 'Haus', source: 'photo', times: 2, exact: 1 },
    { date: '2026-12-01', time: '10:00:00', german: 'Auto', source: 'photo', times: '', exact: '' },
    { date: '2026-12-05', time: '22:01:00', german: 'Hund', source: '', times: 4, exact: 2 },
    { date: '2026-12-05', time: '22:01:00', german: 'Katze', source: 'manual', times: 3, exact: 1 }
  ];
  const plan = planLegacyMigration_(rows, [], []);
  assert.strictEqual(plan.uploads.length, 2);
  assert.strictEqual(plan.uploads[0].id, 'import-2026-12-01-100000');
  assert.strictEqual(plan.uploads[0].description, '');
  assert.strictEqual(plan.uploads[0].title, '');
  assert.strictEqual(plan.uploads[0].photo, '');
  assert.strictEqual(plan.uploads[0].found, 2);
  assert.strictEqual(plan.uploads[0].added, 0);
  assert.strictEqual(plan.uploads[1].id, 'import-2026-12-05-220100');
  assert.strictEqual(JSON.stringify(plan.occurrences), JSON.stringify([
    { uploadId: 'import-2026-12-01-100000', german: 'Haus', count: 2 },
    { uploadId: 'import-2026-12-01-100000', german: 'Auto', count: 1 },
    { uploadId: 'import-2026-12-05-220100', german: 'Hund', count: 4 }
  ]));

  const again = planLegacyMigration_(rows, plan.uploads.map((upload) => upload.id), plan.occurrences);
  assert.strictEqual(again.uploads.length, 0);
  assert.strictEqual(again.occurrences.length, 0);

  const partial = planLegacyMigration_(rows, ['import-2026-12-01-100000'], []);
  assert.strictEqual(partial.uploads.length, 1);
  assert.strictEqual(partial.uploads[0].id, 'import-2026-12-05-220100');
  assert.strictEqual(partial.occurrences.length, 3);
});

test('a word total is the sum of its photo counts', () => {
  const stats = totalsFromOccurrences_([
    { uploadId: 'import-1', german: 'erledigen', count: 1 },
    { uploadId: 'up-2', german: 'Erledigen', count: 3 }
  ]);
  assert.strictEqual(stats.erledigen.uploads, 2);
  assert.strictEqual(stats.erledigen.times, 4);
});

test('sorts words by total, then German, and uploads newest first', () => {
  const views = buildViews_([
    { german: 'Zoo', english: 'zoo', article: 'der', example: 'Der Zoo.', exact: 1, times: 1 },
    { german: 'Apfel', english: 'apple', article: 'der', example: 'Der Apfel.', exact: 9, times: 9 },
    { german: 'Haus', english: 'house', article: 'das', example: 'Das Haus ist alt.', exact: 2, times: 4 }
  ], [
    { id: 'import-2026-12-01-100000', date: '2026-12-01', time: '10:00:00', description: '', title: '', found: 1, added: 0 },
    { id: 'up-2026-12-05-220100-abcd1234', date: '2026-12-05', time: '22:01:00', description: 'A cafe menu on a table.', title: 'Chapter 1', found: 2, added: 1, photo: 'https://drive.google.com/file/d/abc123_XYZ-4567890123456789012/view' }
  ], [
    { uploadId: 'import-2026-12-01-100000', german: 'Haus', count: 1 },
    { uploadId: 'up-2026-12-05-220100-abcd1234', german: 'Haus', count: 3 },
    { uploadId: 'up-2026-12-05-220100-abcd1234', german: 'Apfel', count: 3 },
    { uploadId: 'up-2026-12-05-220100-abcd1234', german: 'Zoo', count: 3 }
  ]);

  assert.strictEqual(JSON.stringify(views.words.map((word) => word.german)), JSON.stringify(['Haus', 'Apfel', 'Zoo']));
  assert.strictEqual(views.words[0].total, 4);
  assert.strictEqual(views.words[0].uploads, 2);
  assert.strictEqual(views.words[1].total, 3);
  assert.strictEqual(views.words[1].uploads, 1);
  assert.strictEqual(views.uploads[0].title, 'Chapter 1');
  assert.strictEqual(views.uploads[0].photo, 'https://drive.google.com/file/d/abc123_XYZ-4567890123456789012/view');
  assert.strictEqual(views.uploads[0].found, 2);
  assert.strictEqual(views.words[0].seen[0].title, 'Chapter 1');
  assert.strictEqual(views.words[0].seen[0].description, 'A cafe menu on a table.');
  assert.strictEqual(views.words[0].seen[0].count, 3);
  assert.strictEqual(views.uploads[0].id, 'up-2026-12-05-220100-abcd1234');
  assert.strictEqual(JSON.stringify(views.uploads[0].words.map((word) => word.german)), JSON.stringify(['Apfel', 'Haus', 'Zoo']));

  const beforeMigration = buildViews_([
    { german: 'Haus', english: 'house', article: 'das', example: 'Das Haus.', exact: 2, times: 4 }
  ], [], []);
  assert.strictEqual(beforeMigration.words[0].total, 4);
  assert.strictEqual(beforeMigration.words[0].uploads, 2);
  assert.strictEqual(beforeMigration.words[0].seen.length, 0);

  const lookedUp = buildViews_([
    { german: 'Fahrrad', english: 'bicycle', article: 'das', example: 'Das Fahrrad ist neu.', source: 'lookup', exact: 0, times: 0 }
  ], [], []);
  assert.strictEqual(lookedUp.words[0].german, 'Fahrrad');
  assert.strictEqual(lookedUp.words[0].total, 0);
  assert.strictEqual(lookedUp.words[0].uploads, 0);
  assert.strictEqual(lookedUp.words[0].seen.length, 0);
});

test('search ignores case and matches umlauts, ae, and the article', () => {
  assert.strictEqual(foldText_('Straße'), foldText_('Strasse'));
  assert.strictEqual(foldText_('Straße'), foldText_('strasse'));
  assert.strictEqual(foldText_('über'), foldText_('ueber'));
  assert.strictEqual(foldText_('über'), foldText_('uber'));
  assert.strictEqual(foldText_('schön'), foldText_('schoen'));
  assert.strictEqual(foldText_('schön'), foldText_('schon'));
  assert.strictEqual(foldText_('Häuser'), foldText_('haeuser'));
  assert.ok(matchesQuery_('das haus', ['das', 'Haus', 'das Haus', 'house']));
  assert.ok(matchesQuery_('haus', ['das', 'Haus']));
  assert.ok(matchesQuery_('HOUSE', ['house']));
  assert.ok(!matchesQuery_('die haus', ['das', 'Haus', 'das Haus']));
  assert.ok(matchesQuery_('strase', ['Die Straße ist lang.']));
  assert.ok(matchesQuery_('', ['Haus']));
});

test('a photo title is required and stays short', () => {
  assert.strictEqual(cleanTitle_('  Chapter   1 '), 'Chapter 1');
  assert.strictEqual(cleanTitle_('   '), '');
  assert.strictEqual(cleanTitle_(null), '');
  assert.strictEqual(cleanTitle_('x'.repeat(90)).length, 80);
  assert.strictEqual(uploadPick_({ id: 'up-1', title: 'Chapter 2', added: 3 }, 'title'), 'Chapter 2');
  assert.strictEqual(uploadPick_({ id: 'up-1' }, 'upload id'), 'up-1');
  assert.strictEqual(uploadPick_({ photo: 'https://drive.google.com/file/d/abc123_XYZ-4567890123456789012/view' }, 'photo'), 'https://drive.google.com/file/d/abc123_XYZ-4567890123456789012/view');
  assert.strictEqual(fileIdFromPhoto_('https://drive.google.com/file/d/abc123_XYZ-4567890123456789012/view?usp=drivesdk'), 'abc123_XYZ-4567890123456789012');
  assert.strictEqual(fileIdFromPhoto_('https://drive.google.com/uc?id=abc123_XYZ-4567890123456789012'), 'abc123_XYZ-4567890123456789012');
  assert.strictEqual(fileIdFromPhoto_(''), '');
  assert.strictEqual(photoFileName_('Chapter 1'), 'Chapter 1.jpg');
  assert.strictEqual(photoFileName_('a/b'), 'a-b.jpg');
});

test('capture stays locked until the password matches', () => {
  assert.throws(() => requireCapturePassword_(''), /Wrong password/);
  assert.throws(() => requireCapturePassword_('de123'), /Wrong password/);
  requireCapturePassword_('DE123');
});

test('a lookup keeps the dictionary form, article, gloss, and example', () => {
  assert.strictEqual(cleanLookupQuery_('  das Fahrrad  '), 'das Fahrrad');
  assert.strictEqual(cleanLookupQuery_(''), '');
  assert.strictEqual(cleanLookupQuery_('x'.repeat(61)), '');
  const item = lookupItem_({ word: 'das fahrrad', gloss: 'bicycle', article: '', example: 'Das Fahrrad ist neu.' });
  assert.strictEqual(item.german, 'Fahrrad');
  assert.strictEqual(item.article, 'das');
  assert.strictEqual(item.english, 'bicycle');
  assert.strictEqual(item.example, 'Das Fahrrad ist neu.');
  assert.ok(lookupWord_({ source: 'lookup' }));
  assert.ok(!lookupWord_({ source: 'photo' }));

  const parsed = parseLookupResponse_(JSON.stringify({
    candidates: [{
      content: { parts: [{ text: '{"word":"Fahrrad","gloss":"bicycle","article":"das","example":"Das Fahrrad ist neu."}' }] }
    }]
  }));
  assert.strictEqual(parsed.word, 'Fahrrad');
  assert.strictEqual(parsed.gloss, 'bicycle');

  const noisy = parseLookupResponse_(JSON.stringify({
    candidates: [{
      content: { parts: [{ text: 'Looking at the word.\n{"word":"Hund","gloss":"dog","article":"der","example":"Der Hund schläft."}' }] }
    }]
  }));
  assert.strictEqual(noisy.word, 'Hund');
  const fallback = lookupItem_({ word: '', gloss: 'bicycle', article: 'das', example: 'Das Fahrrad ist neu.' }, 'Fahrrad');
  assert.strictEqual(fallback.german, 'Fahrrad');
  assert.strictEqual(fallback.english, 'bicycle');
});

test('free-tier lookup uses Flash-Lite and retries only busy errors', () => {
  assert.strictEqual(JSON.stringify(geminiModels_()), JSON.stringify(['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']));
  assert.ok(retryableGeminiStatus_(503, 'high demand'));
  assert.ok(retryableGeminiStatus_(429, 'RESOURCE_EXHAUSTED'));
  assert.ok(!retryableGeminiStatus_(429, 'GenerateRequestsPerDayPerProjectPerModel-FreeTier'));
  assert.ok(!retryableGeminiStatus_(400, 'invalid'));
  assert.strictEqual(geminiHttpError_(503, ''), 'Gemini is busy right now. Try again in a moment.');
  assert.strictEqual(
    geminiHttpError_(429, 'GenerateRequestsPerDayPerProjectPerModel-FreeTier'),
    'The free daily Gemini quota is used up. Try again tomorrow.'
  );
});

test('the page uses the same search folding and status sentence', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'Index.html'), 'utf8');
  assert.ok(html.includes('Already saved'));
  assert.ok(html.includes('>Capture<'));
  assert.ok(html.includes('id="photo-title"'));
  assert.ok(html.includes('Words found'));
  assert.ok(html.includes("textContent = 'View'"));
  assert.ok(!html.includes('Photograph text'));
  assert.ok(html.includes("replace(/ä/g, 'ae')"));
  assert.ok(html.includes("replace(/ß/g, 'ss')"));
  assert.ok(!html.includes('innerHTML'));
  assert.ok(html.indexOf('id="tab-words"') < html.indexOf('id="tab-uploads"'));
  assert.ok(html.indexOf('id="tab-uploads"') < html.indexOf('id="tab-capture"'));
  assert.ok(html.includes('id="tab-de-en"'));
  assert.ok(html.includes('id="tab-en-de"'));
  assert.ok(html.includes('German → English'));
  assert.ok(html.includes('English → German'));
  assert.ok(html.includes('function makeGameQuestion_'));
  assert.ok(html.includes('.saveGamePlayer(name)'));
  assert.ok(html.includes('.saveGameMiss(user, item)'));
  assert.ok(html.includes('.listGameMisses(currentUser_())'));
  assert.ok(!html.includes('localStorage'));
  assert.ok(!html.includes('german-word-tracker-misses'));
  assert.ok(html.includes("return { name: 'de-en' }"));
  assert.ok(html.includes("return { name: 'en-de' }"));
  assert.ok(html.includes("return { name: 'words' }"));
  assert.ok(html.includes('id="ask-llm"'));
  assert.ok(html.includes('Ask LLM'));
  assert.ok(html.includes('id="capture-password"'));
  assert.ok(html.includes("typed !== 'DE123'"));
  assert.ok(html.includes('.lookupWord(query)'));
  assert.ok(html.includes('Trying again'));
  assert.ok(html.includes('placeLookedUpWord_'));
  assert.ok(html.includes('hasSavedWord_'));
  assert.ok(html.includes('!hasSavedWord_(query)'));
});

test('quiz questions use sheet answers and skip incomplete rows', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'Index.html'), 'utf8');
  const start = html.indexOf('function makeGameQuestion_');
  const end = html.indexOf('function gameNeedMessage_');
  assert.ok(start > 0 && end > start);
  const gameContext = { Math, String, Array };
  vm.createContext(gameContext);
  vm.runInContext(html.slice(start, end), gameContext);

  const rows = [
    { german: 'wichtig', english: 'important', article: 'Das', example: 'Das ist ein wichtiges Wort' },
    { german: 'Haus', english: 'house', article: 'das', example: 'Das Haus ist alt.' },
    { german: 'laufen', english: 'to run', article: '', example: 'Ich laufe.' },
    { german: 'leer', english: '', article: '', example: '' },
    { german: '', english: 'empty', article: '', example: '' },
    { german: 'Haus', english: 'House', article: 'das', example: 'Ein Haus.' }
  ];

  for (let i = 0; i < 20; i++) {
    const deEn = gameContext.makeGameQuestion_(rows, 'de-en');
    assert.ok(deEn);
    assert.ok(['wichtig', 'Haus', 'laufen'].includes(deEn.prompt));
    assert.strictEqual(deEn.options.length, 3);
    assert.strictEqual(deEn.options.filter((option) => gameContext.sameAnswer_(option, deEn.correct)).length, 1);
    const keys = deEn.options.map((option) => gameContext.answerKey_(option));
    assert.strictEqual(new Set(keys).size, 3);
    assert.ok(!deEn.prompt.includes('Das '));

    const enDe = gameContext.makeGameQuestion_(rows, 'en-de');
    assert.ok(enDe);
    assert.ok(['important', 'house', 'House', 'to run'].includes(enDe.prompt));
    assert.strictEqual(enDe.options.length, 3);
    assert.strictEqual(enDe.options.filter((option) => gameContext.sameAnswer_(option, enDe.correct)).length, 1);
    const germanKeys = enDe.options.map((option) => gameContext.answerKey_(option));
    assert.strictEqual(new Set(germanKeys).size, 3);
  }

  assert.strictEqual(gameContext.makeGameQuestion_(rows.slice(0, 2), 'de-en'), null);
  assert.strictEqual(gameContext.makeGameQuestion_([
    { german: 'Haus', english: 'house' },
    { german: 'Hausboot', english: 'house' },
    { german: 'laufen', english: 'to run' }
  ], 'de-en'), null);

  assert.strictEqual(gameContext.gameLabel_('advisor / consultant (male)'), 'advisor / consultant');
  assert.strictEqual(gameContext.gameLabel_('advisor / consultant (female)'), 'advisor / consultant');
  assert.strictEqual(gameContext.gameLabel_('  Berater (Male) '), 'Berater');
  assert.strictEqual(gameContext.gameLabel_('Beraterin (Female)'), 'Beraterin');

  const gendered = gameContext.makeGameQuestion_([
    { german: 'Berater', english: 'advisor / consultant (male)', article: 'der', example: 'Der Berater hilft bei Fragen.' },
    { german: 'Beraterin', english: 'advisor / consultant (female)', article: 'die', example: 'Sie ist eine gute Beraterin.' },
    { german: 'Haus', english: 'house', example: 'Das Haus ist alt.' },
    { german: 'laufen', english: 'to run', example: 'Ich laufe.' }
  ], 'de-en');
  assert.ok(gendered);
  assert.ok(!/male|female/i.test(gendered.prompt));
  gendered.options.forEach((option) => {
    assert.ok(!/\(\s*male\s*\)/i.test(option));
    assert.ok(!/\(\s*female\s*\)/i.test(option));
  });
  if (gendered.prompt === 'Berater' || gendered.prompt === 'Beraterin') {
    assert.strictEqual(gendered.correct, 'advisor / consultant');
  }
});

test('game history rows keep player names and wrong answers apart', () => {
  assert.strictEqual(JSON.stringify(GAME_HEADERS), JSON.stringify(['Date', 'Time', 'Player', 'Direction', 'German', 'English', 'Chosen']));
  assert.strictEqual(cleanPlayerName_('  Ada   Lovelace  '), 'Ada Lovelace');
  assert.strictEqual(cleanPlayerName_(''), '');
  assert.strictEqual(gameHistoryPick_({ player: 'Ada', direction: 'de-en', german: 'wichtig' }, 'player'), 'Ada');
  assert.strictEqual(gameHistoryPick_({ chosen: 'house' }, 'chosen'), 'house');
  assert.strictEqual(cleanGameMiss_({ direction: 'de-en', german: 'wichtig', english: 'important', chosen: 'house' }).german, 'wichtig');
  assert.strictEqual(cleanGameMiss_({ direction: 'quiz', german: 'wichtig', english: 'important' }), null);

  const rows = [
    { player: 'Ada', direction: '', german: '', english: '', chosen: '' },
    { player: 'Ada', direction: 'de-en', german: 'wichtig', english: 'important', chosen: 'house' },
    { player: 'Bob', direction: 'en-de', german: 'Haus', english: 'house', chosen: 'laufen' }
  ];
  assert.strictEqual(JSON.stringify(gameMissesForPlayer_(rows, 'ada')), JSON.stringify([
    { german: 'wichtig', english: 'important', direction: 'de-en', chosen: 'house' }
  ]));
  assert.strictEqual(gameMissesForPlayer_(rows, 'Bob').length, 1);
  assert.strictEqual(gameMissesForPlayer_(rows, 'Ada')[0].chosen, 'house');
});

if (!process.exitCode) console.log('all tests passed');

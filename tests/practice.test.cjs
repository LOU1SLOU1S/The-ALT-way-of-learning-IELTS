const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function app() {
    const storage = new Map();
    const context = vm.createContext({
        localStorage: {getItem: key => storage.get(key) ?? null, setItem: (key,value) => storage.set(key,String(value))},
        document: {addEventListener() {}}, window: {addEventListener() {}},
        TextEncoder, TextDecoder, CompressionStream, DecompressionStream, Blob, Response, btoa, atob
    });
    const run = source => vm.runInContext(source,context);
    for (const file of ['curriculum.js', 'assets/tutor-audio/catalog.js', 'assets/tutor-lines.js', 'app.js']) run(fs.readFileSync(path.join(__dirname,'..',file),'utf8'));
    return run;
}

test('every reading key occurs once and its evidence appears in the cited paragraph', () => {
    const run = app();
    for (const p of run('RAW_PASSAGES_DB')) {
        assert.equal(new Set(p.questions.map(q => q.id)).size,p.questions.length,p.title);
        for (const q of p.questions) {
            assert.equal(q.options.filter(v => v === q.correct).length,1,q.id);
            assert.equal(new Set(q.options).size,q.options.length,q.id);
            assert.ok(p.paragraphs[q.evidenceParagraph.charCodeAt(0)-65].includes(q.quote),q.id);
            if (q.correct === 'NOT GIVEN') assert.ok(q.explanation,q.id);
        }
    }
});

test('every vocabulary question has one exact gap and four distinct choices', () => {
    const run = app();
    const words = run('RAW_VOCABULARY_DB');
    const known = new Set(words.map(w => w.word));
    for (const w of words) {
        assert.equal(w.example.split(w.word).length,2,w.word);
        assert.equal(new Set([w.word,...w.distractors]).size,4,w.word);
        assert.ok(w.distractors.every(d => known.has(d)),w.word);
        assert.ok([w.ipa,w.ipaUS].every(pr => /^\/[^\\]+\/$/.test(pr)),w.word);
    }
    for (const b of run('RAW_BUILDERS_DB')) assert.equal(b.fragments.join(' '),b.target);
});

test('a shuffle can place the correct option in every position without changing the source', () => {
    const run = app();
    assert.equal(run(`const source = ['key','b','c','d']; const positions = new Set();
        for (let i=0;i<4;i++) for (let j=0;j<3;j++) for (let k=0;k<2;k++) {
            const draws = [(i+.1)/4,(j+.1)/3,(k+.1)/2];
            positions.add(shuffled(source,() => draws.shift()).indexOf('key'));
        }
        positions.size`),4);
    assert.equal(run("source.join(',')"),'key,b,c,d');
});

test('calendar rollover, skipped days and manual offsets use local dates', () => {
    const run = app();
    run(`localStorage.setItem('ielts_start_date',new Date(2026,2,28,23,58).toISOString())`);
    assert.equal(run('studyDay(new Date(2026,2,29,0,1))'),2);
    assert.equal(run('studyDay(new Date(2026,2,30,0,1))'),3);
    run("localStorage.setItem('ielts_manual_day_offset','4')");
    assert.equal(run('studyDay(new Date(2026,3,4))'),12);
    assert.equal(run("dailyStats({lastStudyDate:'Yesterday',wordsLearnedToday:9},new Date(),2).wordsLearnedToday"),0);
});

test('updated pronunciations retain study history and custom words', () => {
    const run = app();
    const [card,custom] = run(`loadDeck([{id:'w1',word:'mitigate',ipa:'/bad/',repetitions:4,nextReview:'2027-01-02'},
        {id:'own',word:'book club',ipa:'',def:'a reading group'}],new Date())`);
    assert.equal(card.repetitions,4);
    assert.equal(card.nextReview,'2027-01-02');
    assert.equal(card.ipa,'/ˈmɪt.ɪ.ɡeɪt/');
    assert.equal(custom.word,'book club');
});

test('daily publisher selection features releases, rotates the archive and skips future items', () => {
    const run = app();
    run(`const releases = [12,7,3,1].map(n => ({title:String(n),published:new Date(2026,5,n,9).getTime()}))`);
    assert.equal(run('dailyEpisode(releases,new Date(2026,5,7,12)).title'),'7');
    assert.notEqual(run('dailyEpisode(releases,new Date(2026,5,8)).title'),run('dailyEpisode(releases,new Date(2026,5,9)).title'));
    assert.equal(run('dailyEpisode(releases,new Date(2026,4,1))'),null);
});

test('only BBC-hosted recordings play on the page', () => {
    const run = app();
    assert.equal(run("lessonAudioUrl('https://open.live.bbc.co.uk/mediaselector/6/redir/p0x.mp3')"),'https://open.live.bbc.co.uk/mediaselector/6/redir/p0x.mp3');
    assert.equal(run("lessonAudioUrl('https://podcasts.files.bbci.co.uk/p0x.mp3')"),'https://podcasts.files.bbci.co.uk/p0x.mp3');
    for (const url of ['http://open.live.bbc.co.uk/a.mp3','https://bbc.co.uk.example.com/a.mp3','https://evilbbc.co.uk/a.mp3','javascript:alert(1)',null])
        assert.equal(run('lessonAudioUrl(' + JSON.stringify(url) + ')'),null,String(url));
});

test('a transfer link carries study history and custom words without a server', async () => {
    const run = app();
    run(`appState.vocab[0].repetitions = 6; appState.vocab[0].nextReview = '2027-03-04T00:00:00.000Z';
        appState.vocab.push({id:'w_own', word:'book club', def:'a reading group', collocations:['join a book club'], dayUnlocked:1});`);
    const payload = await run('encodeTransfer(progressSnapshot(true))');
    assert.ok(payload.length < 4000, 'link payload is ' + payload.length + ' characters');
    assert.equal(run(`transferPayload('https://example.org/#transfer=${payload}')`), payload);
    const data = await run(`decodeTransfer('${payload}')`);
    const deck = run('loadDeck')(data.vocab, new Date());
    const first = run('appState.vocab[0]');
    const restored = deck.find(w => w.id === first.id);
    assert.equal(restored.repetitions, 6);
    assert.equal(restored.nextReview, '2027-03-04T00:00:00.000Z');
    assert.equal(restored.def, first.def);
    assert.equal(deck.find(w => w.id === 'w_own').def, 'a reading group');
    await assert.rejects(run(`decodeTransfer('${payload.slice(0, payload.length / 2)}')`));
    assert.equal(run("transferPayload('https://example.org/?sync=ABCDEF')"), null);
});

test('every curriculum utterance and scripted tutor cue has both accent recordings', () => {
    const run = app();
    const expected = run(`[
        ...RAW_VOCABULARY_DB.flatMap(w => [w.word, w.example, w.example.replace(w.word, 'blank')]),
        ...RAW_BRITISH_DB.flatMap(b => [b.phrase, b.example])
    ]`);
    const catalog = run('TUTOR_AUDIO_CLIPS');
    assert.deepEqual(new Set(catalog.keys()), new Set(expected));
    const tutors = run('Object.keys(tutorVoices)');
    for (const tutor of tutors) {
        const lines = run('TUTOR_LINES')[tutor];
        const coachFiles = Object.keys(lines).map(cue => cue === 'greeting' ? cue : 'coach-' + cue);
        for (const accent of ['uk', 'us']) {
            const dir = path.join(__dirname, '..', 'assets', 'tutor-audio', tutor, accent);
            for (const stem of [...catalog.values(), ...coachFiles]) {
                assert.ok(fs.statSync(path.join(dir, stem + '.mp3')).size > 1024, stem);
            }
        }
    }
});

test('the selected tutor and accent apply to bundled and custom speech', async () => {
    const run = app();
    run(`
        let played, generated;
        document.getElementById = () => ({});
        globalThis.Audio = class {
            constructor(url) { this.url = url; }
            play() { played = this.url; }
            pause() {}
            removeAttribute() {}
            load() {}
        };
        window.AudioContext = class {
            state = 'running';
            async decodeAudioData() { return {}; }
            createBufferSource() { return {connect() {}, start() {}, disconnect() {}, stop() {}}; }
        };
        window.tutorTTS = {
            cancel() {},
            async synthesize(text, {voice, speed}) {
                generated = {text, voice, speed};
                return { async arrayBuffer() { return new ArrayBuffer(0); } };
            }
        };
    `);
    for (const tutor of ['nyx', 'roxy', 'selene', 'ivy']) {
        for (const [locale, accent] of [['en-US', 'us'], ['en-GB', 'uk']]) {
            run(`currentTutor = '${tutor}'; currentAccent = '${locale}'`);
            await run("speakText('mitigate')");
            assert.equal(run('played'), 'assets/tutor-audio/' + tutor + '/' + accent + '/w1-word.mp3');
            await run("speakText('It’s a [ _____ ] day — shall we go?')");
            assert.equal(run('generated.text'), 'It’s a blank day — shall we go?');
            assert.equal(run('generated.voice'), run(`tutorVoices[currentTutor]['${accent}']`));
            assert.equal(run('generated.speed'), run('tutorVoices[currentTutor].speed'));
        }
    }
});

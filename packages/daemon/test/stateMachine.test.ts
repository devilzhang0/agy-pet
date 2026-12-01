import { zipSync } from 'fflate';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { discoverPetPacks, isSafeRelativeAsset } from '../src/petRegistry.js';
import { PetStateMachine } from '../src/stateMachine.js';
import { unwrapTranscriptArgs } from '../src/transcriptWatcher.js';
import { extractAndValidatePetZip } from '../src/zipImporter.js';

describe('PetStateMachine, Wellness/Pomodoro, TranscriptWatcher & Clones', () => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'agy-pet-test-'));
  const pluginRoot = join(tempRoot, 'plugin');
  const dataDir = join(tempRoot, 'data');
  const codexDir = join(tempRoot, 'codex-pets');

  after(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it('discovers valid Codex pet.json packs and extracts .zip archives safely', () => {
    const botDir = join(pluginRoot, 'pets', 'cyber-bot');
    mkdirSync(botDir, { recursive: true });
    writeFileSync(
      join(botDir, 'pet.json'),
      JSON.stringify({
        id: 'cyber-bot',
        displayName: 'Cyber Bot',
        spritesheetPath: 'spritesheet.png',
        spriteVersionNumber: 2,
      }),
    );
    writeFileSync(join(botDir, 'spritesheet.png'), Buffer.from([137, 80, 78, 71]));

    assert.equal(isSafeRelativeAsset(botDir, 'spritesheet.png'), true);
    assert.equal(isSafeRelativeAsset(botDir, '../secret.txt'), false);

    const archive = zipSync({
      'zip-shiba/pet.json': Buffer.from(
        JSON.stringify({ id: 'zip-shiba', displayName: 'Zip Shiba', spritesheetPath: 'spritesheet.webp' }),
        'utf8',
      ),
      'zip-shiba/spritesheet.webp': new Uint8Array(64).fill(42),
    });
    assert.equal(extractAndValidatePetZip(Buffer.from(archive), codexDir).id, 'zip-shiba');
  });

  it('tails transcript.jsonl for zero-latency tool starts and merges subagent clones', () => {
    const unpacked = unwrapTranscriptArgs({ CommandLine: '"cargo build --release"' });
    assert.equal(unpacked.CommandLine, 'cargo build --release');

    const mainTranscript = join(tempRoot, 'main-transcript.jsonl');
    writeFileSync(mainTranscript, `${JSON.stringify({ step_index: 0, type: 'USER_INPUT' })}\n`);

    const packs = discoverPetPacks(pluginRoot, dataDir, 'http://127.0.0.1:19820', codexDir);
    const sm = new PetStateMachine(packs, dataDir);

    sm.handleHookEvent({
      hookEventName: 'PreInvocation',
      conversationId: 'conv-main-001',
      transcriptPath: mainTranscript,
    });

    appendFileSync(
      mainTranscript,
      `${JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          { name: 'run_command', args: { CommandLine: '"cargo build --release"' } },
          { name: 'invoke_subagent', args: { TypeName: '"browser"' } },
        ],
      })}\n`,
    );
    sm.drainTranscriptForTest('conv-main-001');
    assert.equal(sm.getSnapshot().state, 'running-right');

    appendFileSync(
      mainTranscript,
      `${JSON.stringify({
        step_index: 2,
        type: 'GENERIC',
        content: 'Created the following subagent:\n{"conversationId": "5a430352-b8f2-4595-b9ea-7846e236c03f"}',
      })}\n`,
    );
    sm.drainTranscriptForTest('conv-main-001');
    assert.equal(sm.getSnapshot().activeClones.length, 1);

    const stopMain = sm.handleHookEvent({
      hookEventName: 'Stop',
      conversationId: 'conv-main-001',
      terminationReason: 'NO_TOOL_CALL',
    });
    assert.equal(stopMain.actionableBubble, true);
    assert.equal(stopMain.soundCueKind, 'task_done');

    sm.dispose();
  });

  it('supports configurable Pomodoro & sedentary reminder thresholds', () => {
    const packs = discoverPetPacks(pluginRoot, dataDir, 'http://127.0.0.1:19820', codexDir);
    const sm = new PetStateMachine(packs, dataDir);

    sm.updatePrefs({ pomodoroMinutes: 40, sedentaryMinutes: 15, persona: 'snarky' });
    const pomoStart = sm.controlPomodoro('start');
    assert.equal(pomoStart.pomodoro.active, true);
    assert.equal(pomoStart.pomodoro.totalSec, 40 * 60);

    const pomoStop = sm.controlPomodoro('stop');
    assert.equal(pomoStop.pomodoro.active, false);

    // Simulate 16 minutes of continuous activity crossing the 15-min custom sedentary threshold
    const baseTime = new Date(2026, 10, 30, 14, 0, 0).getTime();
    sm.handleHookEvent({ hookEventName: 'PreInvocation', conversationId: 'c1' }, baseTime);
    sm.handleHookEvent(
      { hookEventName: 'PreInvocation', conversationId: 'c1' },
      baseTime + 10 * 60 * 1000,
    );
    sm.handleHookEvent(
      { hookEventName: 'PostInvocation', conversationId: 'c1' },
      baseTime + 16 * 60 * 1000,
    );
    assert.equal(sm.getSnapshot().soundCueKind, 'wellness');

    sm.dispose();
  });
});

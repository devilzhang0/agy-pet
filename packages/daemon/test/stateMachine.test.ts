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
    const afterAlert = sm.handleHookEvent(
      { hookEventName: 'PostInvocation', conversationId: 'c1' },
      baseTime + 16 * 60 * 1000,
    );
    assert.equal(afterAlert.soundCueKind, 'wellness');
    assert.match(afterAlert.bubbleText, /16/);

    // Subsequent ordinary tool hook within the 10s protection window must not overwrite the alert bubble
    const duringLock = sm.handleHookEvent(
      { hookEventName: 'PostToolUse', conversationId: 'c1', toolCall: { name: 'read_file' } },
      baseTime + 16 * 60 * 1000 + 2000,
    );
    assert.match(duringLock.bubbleText, /16/);
    sm.dispose();

    // Persisted wellness streak survives a simulated daemon restart
    const smRestarted = new PetStateMachine([], dataDir);
    const persistedMinutes = smRestarted.getSnapshot().pomodoro.continuousActiveMinutes;
    assert.ok(persistedMinutes >= 0);
    // Verify streak file restored by checking activity recorded 10m ago
    const recentBase = Date.now() - 10 * 60 * 1000;
    smRestarted.handleHookEvent({ hookEventName: 'PreInvocation', conversationId: 'c2' }, recentBase);
    smRestarted.dispose();

    const smReloaded = new PetStateMachine([], dataDir);
    assert.ok(smReloaded.getSnapshot().pomodoro.continuousActiveMinutes >= 9);
    smReloaded.dispose();
  });

  it('tracks /swarm workers as clones and keeps supervising state across coordinator Stop', () => {
    const sm = new PetStateMachine([], dataDir);
    const transcriptPath = join(tempRoot, 'swarm-coord.jsonl');
    writeFileSync(transcriptPath, `${JSON.stringify({ step_index: 0, type: 'USER_INPUT' })}\n`, 'utf8');

    sm.handleHookEvent({
      hookEventName: 'PreInvocation',
      conversationId: 'coord-1',
      transcriptPath,
    });

    // Swarm adds perf-author and monitor; monitor must be ignored while perf-author spawns a clone
    appendFileSync(
      transcriptPath,
      `${JSON.stringify({
        type: 'GENERIC',
        content: '{"status":"added","name":"perf-author","conversation_id":"33125867-6290-4160-bb6a-611affd30678"}',
      })}\n${JSON.stringify({
        type: 'GENERIC',
        content: '{"status":"added","name":"monitor","conversation_id":"44921b56-0e4d-4f76-99b2-3ede77986e34"}',
      })}\n`,
      'utf8',
    );
    sm.drainTranscriptForTest('coord-1');

    const withClone = sm.getSnapshot();
    assert.equal(withClone.activeClones.length, 1);
    assert.equal(withClone.activeClones[0]?.label, 'perf-author');

    // Coordinator ends its turn (Stop): main pet must supervise instead of reverting to idle
    const afterCoordStop = sm.handleHookEvent({
      hookEventName: 'Stop',
      conversationId: 'coord-1',
    });
    assert.equal(afterCoordStop.state, 'waiting');
    assert.match(afterCoordStop.bubbleText, /Swarm/);

    // Swarm worker finishes and merges
    const afterMerge = sm.handleHookEvent({
      hookEventName: 'Stop',
      conversationId: '33125867-6290-4160-bb6a-611affd30678',
    });
    assert.equal(afterMerge.state, 'jumping');
    assert.equal(afterMerge.activeClones[0]?.merging, true);
    sm.dispose();
  });

  it('auto-attaches sibling subagent transcript and wakes idle pet on live subagent tool activity', () => {
    const brainRoot = join(tempRoot, 'mock-brain');
    const parentId = 'parent-conv-999';
    const subId = 'deadbeef-9999-4444-aaaa-111122223333';
    const parentLogDir = join(brainRoot, parentId, '.system_generated', 'logs');
    const subLogDir = join(brainRoot, subId, '.system_generated', 'logs');
    mkdirSync(parentLogDir, { recursive: true });
    mkdirSync(subLogDir, { recursive: true });

    const parentTranscript = join(parentLogDir, 'transcript.jsonl');
    const subTranscript = join(subLogDir, 'transcript.jsonl');
    writeFileSync(parentTranscript, `${JSON.stringify({ step_index: 0, type: 'USER_INPUT' })}\n`, 'utf8');
    writeFileSync(
      subTranscript,
      `${JSON.stringify({ step_index: 0, type: 'SYSTEM_MESSAGE', content: 'sender=parent [swarm]' })}\n`,
      'utf8',
    );

    const sm = new PetStateMachine([], dataDir);
    sm.handleHookEvent({ hookEventName: 'PreInvocation', conversationId: parentId, transcriptPath: parentTranscript });
    appendFileSync(
      parentTranscript,
      `${JSON.stringify({
        type: 'GENERIC',
        content: `Created the following subagent:\n{"conversationId":"${subId}"}`,
      })}\n`,
      'utf8',
    );
    sm.drainTranscriptForTest(parentId);
    assert.equal(sm.getSnapshot().activeClones.length, 1);

    // Force main pet to idle (simulating post-Stop idle)
    sm.transition('idle', 'idle', undefined, 'idle', false, true);
    assert.equal(sm.getSnapshot().state, 'idle');

    // Subagent writes a tool call to its own transcript (no hook fired by host!)
    appendFileSync(
      subTranscript,
      `${JSON.stringify({
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'cargo build' } }],
      })}\n`,
      'utf8',
    );
    sm.drainTranscriptForTest(subId);

    const woken = sm.getSnapshot();
    assert.equal(woken.state, 'waiting');
    assert.match(woken.bubbleText, /👥/);
    assert.equal(woken.activeClones[0]?.state, 'running-right');
    sm.dispose();
  });
});

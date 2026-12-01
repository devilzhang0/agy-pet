import { z } from 'zod';
import { PET_PERSONAS } from './personas.js';
import { PET_STATES } from './types.js';

export const PetManifestSchema = z.object({
  id: z.string().min(1).max(80).regex(/^[a-zA-Z0-9_-]+$/),
  displayName: z.string().min(1).max(80),
  description: z.string().max(300).optional().default('Custom Codex-compatible companion pet.'),
  spritesheetPath: z.string().min(1).max(120).optional().default('spritesheet.webp'),
  spriteVersionNumber: z.union([z.literal(1), z.literal(2)]).optional().default(1),
});

export const HookEventPayloadSchema = z.object({
  hookEventName: z.string().min(1),
  conversationId: z.string().optional(),
  transcriptPath: z.string().optional(),
  modelName: z.string().optional(),
  lastUserInput: z.string().optional(),
  terminationReason: z.string().optional(),
  error: z.string().optional(),
  toolCall: z
    .object({
      id: z.string().optional(),
      name: z.string().optional(),
      args: z.record(z.unknown()).optional(),
    })
    .optional(),
});

export const ControlActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('switch_skin'),
    petId: z.string().min(1),
  }),
  z.object({
    action: z.literal('set_state'),
    state: z.enum(PET_STATES),
    bubbleText: z.string().max(80).optional(),
    durationMs: z.number().int().min(500).max(30000).optional(),
  }),
  z.object({
    action: z.literal('spawn_demo_clones'),
  }),
  z.object({
    action: z.literal('pomodoro'),
    mode: z.enum(['start', 'stop']),
    minutes: z.number().int().min(1).max(180).optional(),
  }),
  z.object({
    action: z.literal('dismiss_actionable'),
  }),
  z.object({
    action: z.literal('update_prefs'),
    persona: z.enum(PET_PERSONAS).optional(),
    mutedBubbles: z.boolean().optional(),
    pinnedPosition: z.boolean().optional(),
    savedX: z.number().int().nullable().optional(),
    savedY: z.number().int().nullable().optional(),
    scalePreset: z.number().min(0.5).max(2.0).optional(),
    gravityEnabled: z.boolean().optional(),
    autoHideFullscreen: z.boolean().optional(),
    soundEnabled: z.boolean().optional(),
    titlebarPerchEnabled: z.boolean().optional(),
    wellnessReminderEnabled: z.boolean().optional(),
    pomodoroMinutes: z.number().int().min(1).max(180).optional(),
    sedentaryMinutes: z.number().int().min(5).max(360).optional(),
  }),
]);

export const ZipChunkSchema = z.object({
  uploadId: z.string().min(4).max(80),
  chunkIndex: z.number().int().min(0).max(200),
  base64Data: z.string().min(1),
});

export const ZipCommitSchema = z.object({
  uploadId: z.string().min(4).max(80),
  totalChunks: z.number().int().min(1).max(200),
});

export const WindowActionSchema = z.object({
  action: z.enum(['show', 'hide', 'relaunch']),
});

export type ControlAction = z.infer<typeof ControlActionSchema>;

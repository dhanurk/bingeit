import type { IncomingMessage, ServerResponse } from 'node:http';

export interface Probe {
  durationMs: number;
  video: string;
  audio: Array<{ language: string; codec: string; channels: number }>;
}

export const convertible: (src: string) => boolean;
export function readProbe(text: string): Probe;
export function streamArgs(src: string, seconds: number, audio: number, video: string): string[];
export function remuxRoutes(ffmpeg: string): (req: IncomingMessage, res: ServerResponse) => boolean;

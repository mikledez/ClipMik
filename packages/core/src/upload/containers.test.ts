import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MediaError } from '../errors';
import {
  ALLOWED_VIDEO_EXTENSIONS,
  MAX_CONTAINER_DETECTION_BYTES,
  detectVideoContainerFromBuffer,
  detectVideoContainerFromPath,
} from './containers';

/** Minimal ISO-BMFF header: ftyp box with the mp42 brand. */
const MP4_BUFFER = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00,
  0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x00, 0x00,
]);

const FLV_BUFFER = Buffer.concat([
  // "FLV", version 1, flags 0x05, data offset 9.
  Buffer.from([0x46, 0x4c, 0x56, 0x01, 0x05, 0x00, 0x00, 0x00, 0x09]),
  Buffer.alloc(64, 0),
]);

function makeTsPacket(): Buffer {
  const packet = Buffer.alloc(188, 0);
  // Sync byte 0x47, then a plausible payload-unit-start header.
  packet[0] = 0x47;
  packet[1] = 0x40;
  packet[2] = 0x00;
  packet[3] = 0x10;
  return packet;
}

const TS_BUFFER = Buffer.concat([makeTsPacket(), makeTsPacket(), makeTsPacket()]);

const ZIP_BUFFER = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  Buffer.alloc(64, 0),
]);

describe('video container detection', () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  it('detects a minimal MP4 buffer', async () => {
    await expect(detectVideoContainerFromBuffer(MP4_BUFFER)).resolves.toEqual({
      ext: 'mp4',
      mime: 'video/mp4',
    });
  });

  it('detects a minimal FLV (Twitch) buffer', async () => {
    await expect(detectVideoContainerFromBuffer(FLV_BUFFER)).resolves.toEqual({
      ext: 'flv',
      mime: 'video/x-flv',
    });
  });

  it('detects a minimal MPEG-TS (Twitch) buffer', async () => {
    await expect(detectVideoContainerFromBuffer(TS_BUFFER)).resolves.toEqual({
      ext: 'mts',
      mime: 'video/mp2t',
    });
  });

  it('detects a source file by content', async () => {
    dir = await mkdtemp(join(tmpdir(), 'clipmik-containers-'));
    const filePath = join(dir, 'source.bin');
    await writeFile(filePath, MP4_BUFFER);
    await expect(detectVideoContainerFromPath(filePath)).resolves.toMatchObject({ ext: 'mp4' });
  });

  it('detects the header of a large buffer without reading the whole payload', async () => {
    const large = Buffer.concat([MP4_BUFFER, Buffer.alloc(MAX_CONTAINER_DETECTION_BYTES * 4)]);
    await expect(detectVideoContainerFromBuffer(large)).resolves.toEqual({
      ext: 'mp4',
      mime: 'video/mp4',
    });
  });

  it('rejects archives and plain text', async () => {
    await expect(detectVideoContainerFromBuffer(ZIP_BUFFER)).rejects.toThrow(MediaError);
    await expect(detectVideoContainerFromBuffer(Buffer.from('hello world'))).rejects.toThrow(
      MediaError,
    );
  });

  it('rejects empty input and missing files', async () => {
    await expect(detectVideoContainerFromBuffer(new Uint8Array())).rejects.toThrow(MediaError);
    await expect(detectVideoContainerFromPath('')).rejects.toThrow(MediaError);
    await expect(detectVideoContainerFromPath('/definitely/not/here.mp4')).rejects.toThrow(
      MediaError,
    );
  });

  it('limits the allowed extensions to M1 containers', () => {
    expect([...ALLOWED_VIDEO_EXTENSIONS]).toEqual([
      'mp4',
      'mov',
      'm4v',
      'mkv',
      'webm',
      'mts',
      'flv',
    ]);
  });
});

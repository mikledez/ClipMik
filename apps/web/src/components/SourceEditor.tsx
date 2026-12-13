'use client';

import Link from 'next/link';
import { useRef, useState, type FormEvent } from 'react';

import { formatTimestamp, formatTimestampCompact, parseTimestamp } from '@clipmik/core/time';

import type { ClipDto, SourceDto } from '@/lib/api-types';
import { ApiRequestError, apiPost, formatBytes, usePolled } from '@/lib/client';

import { ClipList, hasPendingClips } from './ClipList';
import { StatusBadge } from './StatusBadge';

function tryParse(value: string): number | undefined {
  try {
    return parseTimestamp(value);
  } catch {
    return undefined;
  }
}

function ClipForm({ source, onCreated }: { source: SourceDto; onCreated: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [start, setStart] = useState('00:00:00.000');
  const [end, setEnd] = useState(() =>
    formatTimestamp(Math.min(30_000, source.durationMs ?? 30_000)),
  );
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [playerError, setPlayerError] = useState(false);

  const startMs = tryParse(start);
  const endMs = tryParse(end);
  const lengthMs = startMs !== undefined && endMs !== undefined ? endMs - startMs : undefined;

  const current = (): string => formatTimestamp((videoRef.current?.currentTime ?? 0) * 1000);
  const seek = (ms: number | undefined) => {
    if (ms !== undefined && videoRef.current !== null) {
      videoRef.current.currentTime = ms / 1000;
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    setFields({});
    try {
      await apiPost<ClipDto>('/api/clips', {
        videoSourceId: source.id,
        title: title.trim() || `${source.title} ${start}`,
        start,
        end,
        preset: 'vertical-9x16',
      });
      setTitle('');
      onCreated();
    } catch (caught) {
      if (caught instanceof ApiRequestError) {
        setError(caught.message);
        setFields(caught.fields);
      } else {
        setError('Could not create the clip');
      }
    } finally {
      setBusy(false);
    }
  };

  const showPlayer = source.browserPlayable && !playerError;

  return (
    <section className="panel">
      <h2>Make a clip</h2>
      {showPlayer ? (
        <video
          ref={videoRef}
          src={`/api/sources/${source.id}/stream`}
          controls
          preload="metadata"
          onError={() => setPlayerError(true)}
        />
      ) : (
        <p className="muted">
          This browser cannot play {source.mimeType ?? 'this file'} directly. Enter the timestamps
          by hand (for example from VLC or mpv); the clip itself renders normally.
        </p>
      )}
      <form onSubmit={submit} style={{ display: 'grid', gap: '0.75rem', marginTop: '0.75rem' }}>
        <div className="row">
          <label>
            Start
            <div className="row">
              <input className="mono" value={start} onChange={(e) => setStart(e.target.value)} required />
              {showPlayer && (
                <button type="button" className="secondary" onClick={() => setStart(current())}>
                  Set from player
                </button>
              )}
              {showPlayer && (
                <button type="button" className="secondary" onClick={() => seek(startMs)}>
                  Go
                </button>
              )}
            </div>
            {fields.start !== undefined && <span className="field-error">{fields.start}</span>}
          </label>
          <label>
            End
            <div className="row">
              <input className="mono" value={end} onChange={(e) => setEnd(e.target.value)} required />
              {showPlayer && (
                <button type="button" className="secondary" onClick={() => setEnd(current())}>
                  Set from player
                </button>
              )}
              {showPlayer && (
                <button type="button" className="secondary" onClick={() => seek(endMs)}>
                  Go
                </button>
              )}
            </div>
            {fields.end !== undefined && <span className="field-error">{fields.end}</span>}
          </label>
        </div>
        <div className="row">
          <label className="grow">
            Title
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={120}
              placeholder={`${source.title} ${start}`}
            />
            {fields.title !== undefined && <span className="field-error">{fields.title}</span>}
          </label>
          <span className="muted">
            Length: {lengthMs !== undefined && lengthMs > 0 ? formatTimestamp(lengthMs) : '—'} · 1080×1920 MP4
          </span>
          <button type="submit" disabled={busy || lengthMs === undefined || lengthMs <= 0}>
            {busy ? 'Queuing…' : 'Create clip'}
          </button>
        </div>
        {error !== undefined && <p className="error">{error}</p>}
      </form>
    </section>
  );
}

export function SourceEditor({ id }: { id: string }) {
  const source = usePolled<SourceDto>(`/api/sources/${id}`, (s) => s.status === 'PROCESSING');
  const clips = usePolled<ClipDto[]>(
    `/api/clips?videoSourceId=${encodeURIComponent(id)}`,
    hasPendingClips,
  );

  if (source.data === undefined) {
    return (
      <section className="panel">
        {source.error !== undefined ? <p className="error">{source.error}</p> : <p className="muted">Loading…</p>}
        <Link href="/">Back</Link>
      </section>
    );
  }
  const s = source.data;

  return (
    <>
      <section className="panel">
        <div className="row">
          <h2 className="grow" style={{ margin: 0 }}>
            {s.title}
          </h2>
          <StatusBadge status={s.status} />
        </div>
        <p className="muted">
          {s.originalFilename} · {formatBytes(s.sizeBytes)}
          {s.durationMs !== null && ` · ${formatTimestampCompact(s.durationMs)}`}
          {s.width !== null && ` · ${s.width}×${s.height}`}
        </p>
        {s.status === 'PROCESSING' && <p>Reading video metadata…</p>}
        {s.status === 'FAILED' && <p className="error">{s.error ?? 'This recording could not be read.'}</p>}
      </section>

      {s.status === 'READY' && <ClipForm source={s} onCreated={clips.reload} />}

      <section className="panel">
        <h2>Clips from this recording</h2>
        {clips.error !== undefined && <p className="error">{clips.error}</p>}
        {clips.data !== undefined && <ClipList clips={clips.data} showPreview />}
      </section>
    </>
  );
}

'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';

import { formatTimestampCompact } from '@clipmik/core/time';

import type { ClipDto, ImportCandidateDto, SourceDto } from '@/lib/api-types';
import { ApiRequestError, apiPost, formatBytes, usePolled } from '@/lib/client';

import { ClipList, hasPendingClips } from './ClipList';
import { StatusBadge } from './StatusBadge';

interface ImportsResponse {
  directories: string[];
  candidates: ImportCandidateDto[];
}

function ImportForm({ onImported }: { onImported: () => void }) {
  const imports = usePolled<ImportsResponse>('/api/imports', () => false);
  const [path, setPath] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await apiPost<SourceDto>('/api/imports', { path, ...(title ? { title } : {}) });
      setPath('');
      setTitle('');
      onImported();
    } catch (caught) {
      setError(caught instanceof ApiRequestError ? caught.message : 'Import failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel">
      <h2>Import a recording</h2>
      <p className="muted">
        Put recordings (.mp4, .mkv, .ts, .flv, .mov, .webm) in{' '}
        {imports.data?.directories.map((dir) => (
          <code key={dir} className="mono">
            {dir}{' '}
          </code>
        )) ?? 'an import directory'}
        and pick one below, or paste its full path. Files outside these directories are refused.
      </p>
      <div className="row">
        <select
          className="grow"
          value=""
          onChange={(event) => setPath(event.target.value)}
          aria-label="Recordings found"
        >
          <option value="">
            {imports.data === undefined
              ? 'Looking for recordings…'
              : `${imports.data.candidates.length} recording(s) found — choose…`}
          </option>
          {imports.data?.candidates.map((candidate) => (
            <option key={candidate.path} value={candidate.path}>
              {candidate.name} ({formatBytes(candidate.sizeBytes)})
            </option>
          ))}
        </select>
        <button type="button" className="secondary" onClick={imports.reload}>
          Rescan
        </button>
      </div>
      <form onSubmit={submit} className="row" style={{ marginTop: '0.5rem' }}>
        <input
          className="grow mono"
          placeholder="/full/path/to/recording.ts"
          value={path}
          onChange={(event) => setPath(event.target.value)}
          aria-label="Recording path"
          required
        />
        <input
          placeholder="Title (optional)"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={120}
          aria-label="Title"
        />
        <button type="submit" disabled={busy || path.trim() === ''}>
          {busy ? 'Importing…' : 'Import'}
        </button>
      </form>
      {error !== undefined && <p className="error">{error}</p>}
    </section>
  );
}

export function Dashboard() {
  const sources = usePolled<SourceDto[]>('/api/sources', (rows) =>
    rows.some((row) => row.status === 'PROCESSING'),
  );
  const clips = usePolled<ClipDto[]>('/api/clips', hasPendingClips);

  return (
    <>
      <ImportForm onImported={sources.reload} />

      <section className="panel">
        <h2>Recordings</h2>
        {sources.error !== undefined && <p className="error">{sources.error}</p>}
        {sources.data === undefined && sources.error === undefined && <p className="muted">Loading…</p>}
        {sources.data?.length === 0 && <p className="muted">No recordings imported yet.</p>}
        {sources.data !== undefined && sources.data.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Title</th>
                <th>Status</th>
                <th>Length</th>
                <th>Resolution</th>
                <th>Size</th>
              </tr>
            </thead>
            <tbody>
              {sources.data.map((source) => (
                <tr key={source.id}>
                  <td>
                    <Link href={`/sources/${source.id}`}>{source.title}</Link>
                    <div className="muted">{source.originalFilename}</div>
                  </td>
                  <td>
                    <StatusBadge status={source.status} />
                    {source.error !== null && <div className="field-error">{source.error}</div>}
                  </td>
                  <td className="mono">
                    {source.durationMs === null ? '—' : formatTimestampCompact(source.durationMs)}
                  </td>
                  <td>{source.width === null ? '—' : `${source.width}×${source.height}`}</td>
                  <td>{formatBytes(source.sizeBytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="panel">
        <h2>Clips</h2>
        {clips.error !== undefined && <p className="error">{clips.error}</p>}
        {clips.data === undefined && clips.error === undefined && <p className="muted">Loading…</p>}
        {clips.data !== undefined && <ClipList clips={clips.data} />}
      </section>
    </>
  );
}

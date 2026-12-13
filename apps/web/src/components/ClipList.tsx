'use client';

import { formatTimestamp } from '@clipmik/core/time';

import type { ClipDto } from '@/lib/api-types';
import { formatBytes } from '@/lib/client';

import { StatusBadge } from './StatusBadge';

export function ClipList({ clips, showPreview = false }: { clips: ClipDto[]; showPreview?: boolean }) {
  if (clips.length === 0) {
    return <p className="muted">No clips yet.</p>;
  }
  return (
    <table>
      <thead>
        <tr>
          <th>Title</th>
          <th>Range</th>
          <th>Status</th>
          <th>Output</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {clips.map((clip) => (
          <tr key={clip.id}>
            <td>{clip.title}</td>
            <td className="mono">
              {formatTimestamp(clip.startMs)} → {formatTimestamp(clip.endMs)}
            </td>
            <td>
              <div className="row">
                <StatusBadge status={clip.status} />
                {clip.status === 'RUNNING' && (
                  <progress max={100} value={clip.progress} aria-label="Render progress" />
                )}
                {clip.status === 'RUNNING' && <span className="muted">{clip.progress}%</span>}
              </div>
              {clip.error !== null && <div className="field-error">{clip.error}</div>}
            </td>
            <td className="muted">
              {clip.status === 'COMPLETED' ? formatBytes(clip.outputSizeBytes) : '—'}
            </td>
            <td>
              {clip.status === 'COMPLETED' && (
                <div className="row">
                  {showPreview && (
                    <video
                      className="clip-preview"
                      src={`/api/clips/${clip.id}/video`}
                      controls
                      preload="metadata"
                    />
                  )}
                  <a href={`/api/clips/${clip.id}/download`} download>
                    Download
                  </a>
                </div>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function hasPendingClips(clips: ClipDto[]): boolean {
  return clips.some((clip) => clip.status === 'QUEUED' || clip.status === 'RUNNING');
}

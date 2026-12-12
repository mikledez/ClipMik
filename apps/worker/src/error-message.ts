const MAX_MESSAGE_LENGTH = 500;

/**
 * Convert an unknown thrown value into a short, single-line message suitable
 * for a database `error` column or a structured log.
 *
 * We deliberately use only `Error.message` (never `stack`) and replace
 * absolute filesystem paths with their final segment, because process and
 * storage errors routinely embed temp/storage paths that should not leak into
 * user-visible records.
 */
export function toErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const singleLine = Array.from(raw, (character) => {
    const code = character.charCodeAt(0);
    return code < 0x20 || code === 0x7f ? ' ' : character;
  })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();

  // Windows drives first, then POSIX-style absolute paths. Both are reduced to
  // their basename; keeping the rest of the message intact preserves context.
  const withoutPaths = singleLine
    .replace(/[A-Za-z]:[\\/][^\s"'`]+/g, basename)
    .replace(/(?<=^|[\s"'`(=])(?:\/[\w.@+-]+)+/g, basename)
    .replace(/\b(?:sources|clips)\/[^\s"'`]+/g, basename)
    .trim();

  if (withoutPaths.length === 0) {
    return 'Unknown error';
  }
  return withoutPaths.slice(0, MAX_MESSAGE_LENGTH);
}

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? path;
}

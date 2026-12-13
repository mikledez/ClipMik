export function StatusBadge({ status }: { status: string }) {
  return <span className={`status status-${status}`}>{status.toLowerCase()}</span>;
}

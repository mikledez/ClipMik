import { SourceEditor } from '@/components/SourceEditor';

export default async function SourcePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SourceEditor id={id} />;
}

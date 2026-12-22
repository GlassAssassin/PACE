// The download manager (spec/10 §10.0). Every large file the app can use but does not ship with is
// listed here with its name, its size, its license and what it enables. Nothing is fetched until
// the learner has opened one item and confirmed it. A download shows its progress, is verified
// when it arrives, and can be deleted at any time. The files stay on this computer and are served
// to the app by its own local server.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, HardDrive, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { AssetDto, AssetsDto } from '@pace/core';
import { api } from '../api';
import { Badge, Button, Card, Meter, Notice } from '../ui';

/** A size in everyday units: "2.3 MB", "1.2 GB". */
export function sizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

const host = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

const STATE: Record<AssetDto['state'], { label: string; tone: 'ok' | 'neutral' | 'warn' | 'accent' }> = {
  present: { label: 'On this computer', tone: 'ok' },
  absent: { label: 'Not downloaded', tone: 'neutral' },
  downloading: { label: 'Downloading', tone: 'accent' },
  failed: { label: 'Did not arrive', tone: 'warn' },
};

function AssetCard({ asset, folder }: { asset: AssetDto; folder: string }) {
  const qc = useQueryClient();
  const [asking, setAsking] = useState<'download' | 'delete' | null>(null);
  const done = (dto?: AssetDto) => {
    setAsking(null);
    if (dto) qc.setQueryData<AssetsDto>(['assets'], (old) => (old ? { ...old, assets: old.assets.map((a) => (a.id === dto.id ? dto : a)) } : old));
    void qc.invalidateQueries({ queryKey: ['assets'] });
  };
  const start = useMutation({ mutationFn: () => api.downloadAsset(asset.id), onSuccess: done });
  const stop = useMutation({ mutationFn: () => api.cancelAsset(asset.id), onSuccess: () => done() });
  const remove = useMutation({ mutationFn: () => api.deleteAsset(asset.id), onSuccess: done });
  const size = `${asset.approximate ? 'about ' : ''}${sizeWords(asset.bytes)}`;
  const state = STATE[asset.state];
  const failure = start.error ?? remove.error ?? stop.error;

  return (
    <div data-testid={`asset-${asset.id}`}>
    <Card title={asset.name} action={<Badge tone={state.tone}>{state.label}</Badge>}>
      <div className="space-y-3">
        <p>{asset.enables}</p>
        <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
          <dt className="font-semibold">Size</dt>
          <dd data-testid="asset-size">{size}</dd>
          <dt className="font-semibold">License</dt>
          <dd>
            {asset.license.spdx}{' '}
            <a className="text-accent underline" href={asset.license.url} target="_blank" rel="noreferrer noopener">
              Read it on {host(asset.license.url)}
            </a>
            {asset.license.attribution && <span className="block text-muted">{asset.license.attribution}</span>}
          </dd>
          <dt className="font-semibold">Used by</dt>
          <dd>{asset.usedBy}</dd>
          <dt className="font-semibold">Comes from</dt>
          <dd>
            <a className="text-accent underline" href={asset.homepage} target="_blank" rel="noreferrer noopener">
              {host(asset.homepage)}
            </a>
          </dd>
        </dl>
        {asset.notUsedYet && <p className="text-sm text-muted">{asset.notUsedYet}</p>}
        {asset.blocked && <p className="text-sm text-muted">{asset.blocked}</p>}
        {asset.error && (
          <Notice tone="warn" title="The download did not finish">
            {asset.error}
          </Notice>
        )}
        {failure && <Notice tone="warn">{(failure as Error).message}</Notice>}

        {asset.state === 'downloading' && asset.progress && (
          <div className="space-y-2">
            <Meter value={asset.progress.totalBytes > 0 ? asset.progress.receivedBytes / asset.progress.totalBytes : 0} label={`${sizeWords(asset.progress.receivedBytes)} of ${sizeWords(asset.progress.totalBytes)}`} />
            <Button size="sm" onClick={() => stop.mutate()} disabled={stop.isPending} data-testid="asset-stop">
              Stop
            </Button>
          </div>
        )}

        {asking === 'download' && (
          // The one place a download can start: this item, named, with its size and where it comes from.
          <div className="space-y-3 rounded-2xl border border-accent bg-accent-soft px-4 py-3" role="group" aria-label={`Confirm the download of ${asset.name}`} data-testid="asset-confirm">
            <p className="font-semibold">Download {asset.name}?</p>
            <p className="text-sm">
              {size} will be fetched from its source ({host(asset.homepage)}) and kept {folder ? <>in <span className="break-all font-mono text-[13px]">{folder}</span></> : 'on the computer PACE runs on'}. It is checked when it arrives, used only on this computer, and you can
              delete it here at any time.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" onClick={() => start.mutate()} disabled={start.isPending} data-testid="asset-confirm-yes">
                <Download className="size-4" aria-hidden /> Download {size}
              </Button>
              <Button onClick={() => setAsking(null)} data-testid="asset-confirm-no">
                Not now
              </Button>
            </div>
          </div>
        )}
        {asking === 'delete' && (
          <div className="space-y-3 rounded-2xl border border-line bg-sunken px-4 py-3" role="group" aria-label={`Confirm deleting ${asset.name}`} data-testid="asset-delete-confirm">
            <p className="font-semibold">Delete {asset.name} from this computer?</p>
            <p className="text-sm">Activities that need it will offer another question until you download it again.</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" onClick={() => remove.mutate()} disabled={remove.isPending} data-testid="asset-delete-yes">
                Delete it
              </Button>
              <Button onClick={() => setAsking(null)}>Keep it</Button>
            </div>
          </div>
        )}

        {asking === null && (
          <div className="flex flex-wrap gap-2">
            {(asset.state === 'absent' || asset.state === 'failed') && (
              <Button variant={asset.canDownload ? 'primary' : 'secondary'} disabled={!asset.canDownload} onClick={() => setAsking('download')} data-testid="asset-download">
                <Download className="size-4" aria-hidden /> {asset.state === 'failed' ? 'Try again…' : 'Download…'}
              </Button>
            )}
            {asset.state === 'present' && (
              <Button onClick={() => setAsking('delete')} data-testid="asset-delete">
                <Trash2 className="size-4" aria-hidden /> Delete…
              </Button>
            )}
          </div>
        )}
      </div>
    </Card>
    </div>
  );
}

export function DownloadsTab() {
  const query = useQuery({
    queryKey: ['assets'],
    queryFn: api.assets,
    // While something is arriving, its progress is asked for about once a second.
    refetchInterval: (q) => (q.state.data?.assets.some((a) => a.state === 'downloading') ? 800 : false),
  });
  if (query.isLoading) return <p className="text-muted">Loading…</p>;
  if (query.error || !query.data) return <Notice tone="warn">The list of downloads could not be loaded.</Notice>;
  const { assets, folder, bytesOnDisk } = query.data;
  return (
    <div className="space-y-5" data-testid="downloads">
      <Notice tone="accent" title="Nothing is downloaded unless you ask for it">
        <p>These are larger files some activities can use, such as speech models. Each one is fetched only when you choose it here and confirm. They are kept on this computer and never shared.</p>
        <p className="mt-2 flex flex-wrap items-center gap-x-2 text-sm">
          <HardDrive className="size-4" aria-hidden />
          <span data-testid="downloads-used">{bytesOnDisk > 0 ? `${sizeWords(bytesOnDisk)} in use.` : 'Nothing downloaded yet.'}</span>
          <span className="break-all font-mono text-[13px] text-muted">{folder}</span>
        </p>
      </Notice>
      <div className="grid gap-4 lg:grid-cols-2">
        {assets.map((a) => (
          <AssetCard key={a.id} asset={a} folder={folder} />
        ))}
      </div>
    </div>
  );
}

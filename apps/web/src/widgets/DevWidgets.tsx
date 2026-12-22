// A test page: every widget in the catalog, drawn from JSON alone. By default it shows the
// catalog's own fixtures; the end-to-end tests can hand it any other JSON through
// `window.__paceWidgets` before the page loads. It runs the same view rules the server runs
// (`publicWidget`, `applyWidgetInput`), so what is held back in a lesson is held back here too.
import { useState } from 'react';
import { applyWidgetInput, MINIMAP_FIXTURE_MAP, newWidgetState, publicWidget, WIDGET_FIXTURE_LIST, type MinimapNode, type WidgetAsset, type WidgetInput } from '@pace/core/widgets';
import { Card } from '../ui';
import { WidgetView } from './Widget';

declare global {
  interface Window {
    __paceWidgets?: WidgetAsset[];
    __paceWidgetMap?: MinimapNode[];
  }
}

function Fixture({ asset }: { asset: WidgetAsset }) {
  const [state, setState] = useState(newWidgetState);
  const [refused, setRefused] = useState<string | null>(null);
  const send = (input: WidgetInput) => {
    const result = applyWidgetInput(asset, state, input);
    setRefused(result.ok ? null : result.error);
    if (result.ok) setState(result.state);
  };
  return (
    <Card title={asset.widget}>
      <div className="space-y-3" data-fixture={asset.widget}>
        <WidgetView view={publicWidget(asset, state, 'dev', window.__paceWidgetMap ?? MINIMAP_FIXTURE_MAP)} textAlternative={asset.text_alternative} disabled={false} onInput={send} />
        {refused && (
          <p role="alert" className="text-sm text-danger">
            {refused}
          </p>
        )}
      </div>
    </Card>
  );
}

export function DevWidgets() {
  const assets = window.__paceWidgets ?? WIDGET_FIXTURE_LIST;
  return (
    <main className="mx-auto max-w-3xl space-y-6 p-4 sm:p-6" data-testid="widget-fixtures">
      <h1 className="text-2xl font-bold">Widget catalog</h1>
      {assets.map((asset, i) => (
        <Fixture key={`${asset.widget}-${i}`} asset={asset} />
      ))}
    </main>
  );
}

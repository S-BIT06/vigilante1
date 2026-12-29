import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { Field, Notice } from '../components/ui/Field';
import { PageHead } from '../components/ui/PageHead';
import { StatePanel } from '../components/ui/StatePanel';

type SlotKey = 'llm_tirion_1' | 'llm_tirion_2' | 'llm_omega_1' | 'llm_omega_2';

interface SlotData {
  provider: string;
  modelName: string;
  customEndpoint: string;
  hasKey: boolean;
  last4: string | null;
  updatedAt: string | null;
}

interface MetricsData {
  models: Array<{ model: string; tokens: number; costUsd: number; tasks: number }>;
  rules: Array<{ rule: string; total: number; passed: number; passRate: number }>;
}

const SLOT_LABELS: Record<SlotKey, { title: string; subtitle: string }> = {
  llm_tirion_1: { title: 'Fixing, first try', subtitle: 'Changes the code.' },
  llm_tirion_2: { title: 'Fixing, second try', subtitle: 'Used only when the first try did not pass the checks.' },
  llm_omega_1: { title: 'Planning', subtitle: 'Decides what to work on, and checks the result.' },
  llm_omega_2: { title: 'Planning, second try', subtitle: 'Looks at what went wrong the first time.' },
};

export const DeveloperModePage: React.FC = () => {
  const { user, refreshSession } = useAuth();
  const [slots, setSlots] = useState<Record<SlotKey, SlotData> | null>(null);
  const [metrics, setMetrics] = useState<MetricsData | null>(null);
  const [draftKeys, setDraftKeys] = useState<Record<string, string>>({});
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; message: string } | undefined>
  >({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const loadConfig = useCallback(async () => {
    if (!user?.developerModeEnabled) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [cfgRes, metRes] = await Promise.all([
        apiRequest<{ slots: Record<SlotKey, SlotData> }>('/api/developer-mode/config'),
        apiRequest<MetricsData>('/api/developer-mode/metrics'),
      ]);
      setSlots(cfgRes.slots);
      setMetrics(metRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The models could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [user?.developerModeEnabled]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  if (!user?.developerModeEnabled) {
    return (
      <div className="page">
        <PageHead title="Developer mode is off" text="It lets you try other models, and shows what each model costs and how well each rule works.">
          <Link to="/settings" className="btn btn-gold">
            Turn it on in the settings
          </Link>
        </PageHead>
      </div>
    );
  }

  const updateSlotField = (slot: SlotKey, field: keyof SlotData, value: string) => {
    setSlots((prev) =>
      prev
        ? {
            ...prev,
            [slot]: {
              ...prev[slot],
              [field]: value,
            },
          }
        : prev,
    );
  };

  const handleTest = async (slot: SlotKey) => {
    if (!slots) return;
    const cfg = slots[slot];
    setTestResults((prev) => ({ ...prev, [slot]: undefined }));
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>(
        '/api/developer-mode/test-connection',
        {
          method: 'POST',
          body: JSON.stringify({
            slot,
            provider: cfg.provider,
            modelName: cfg.modelName,
            customEndpoint: cfg.customEndpoint,
            apiKey: draftKeys[slot] || undefined,
          }),
        },
      );
      setTestResults((prev) => ({ ...prev, [slot]: { ok: res.ok, message: res.message } }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [slot]: { ok: false, message: err instanceof Error ? err.message : 'The test did not work.' },
      }));
    }
  };

  const handleSaveSlot = async (slot: SlotKey) => {
    if (!slots) return;
    const cfg = slots[slot];
    setBanner(null);
    setSaveError(null);
    try {
      const res = await apiRequest<{ last4: string }>('/api/developer-mode/config', {
        method: 'PUT',
        body: JSON.stringify({
          slot,
          provider: cfg.provider,
          modelName: cfg.modelName,
          customEndpoint: cfg.customEndpoint,
          apiKey: draftKeys[slot] || undefined,
        }),
      });
      setDraftKeys((prev) => ({ ...prev, [slot]: '' }));
      setBanner(`"${SLOT_LABELS[slot].title}" is saved with the key that ends in ${res.last4}.`);
      await loadConfig();
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [slot]: { ok: false, message: err instanceof Error ? err.message : 'It could not be saved.' },
      }));
    }
  };

  const attempt = async (what: () => Promise<unknown>, done: string) => {
    setBanner(null);
    setSaveError(null);
    try {
      await what();
      setBanner(done);
      await loadConfig();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'That could not be saved.');
    }
  };
  const handleRemoveKey = (slot: SlotKey) =>
    attempt(() => apiRequest(`/api/developer-mode/keys/${slot}`, { method: 'DELETE' }), `The key for "${SLOT_LABELS[slot].title}" is removed.`);
  const handleResetDefaults = () =>
    attempt(async () => {
      await apiRequest('/api/developer-mode/reset', { method: 'POST', body: '{}' });
      await refreshSession();
    }, 'Everything is set back.');

  return (
    <div className="page">
      <PageHead title="Developer mode" text="Try other models here. Shifts use the models that are signed in on your server, not these keys.">
        <button type="button" onClick={() => void handleResetDefaults()} className="btn btn-quiet">
          Set everything back
        </button>
      </PageHead>

      {(banner || saveError) && (
        <div className="mb-8">
          <Notice kind={saveError ? 'need' : 'ok'}>{saveError ?? banner}</Notice>
        </div>
      )}

      <StatePanel loading={loading && !slots} error={error} onRetry={loadConfig}>
        {slots && (
          <div className="grid gap-x-16 gap-y-14 lg:grid-cols-2">
            {(Object.keys(SLOT_LABELS) as SlotKey[]).map((slotKey) => {
              const cfg = slots[slotKey];
              const test = testResults[slotKey];
              return (
                <section key={slotKey} className="space-y-5">
                  <div>
                    <h2 className="font-title text-[22px] font-semibold">{SLOT_LABELS[slotKey].title}</h2>
                    <p className="mt-1 text-soft">{SLOT_LABELS[slotKey].subtitle}</p>
                  </div>
                  <div className="grid gap-5 sm:grid-cols-2">
                    <div>
                      <label htmlFor={`${slotKey}-provider`} className="field-label">
                        Provider
                      </label>
                      <select id={`${slotKey}-provider`} value={cfg.provider} onChange={(e) => updateSlotField(slotKey, 'provider', e.target.value)} className="field">
                        <option value="openai">OpenAI</option>
                        <option value="anthropic">Anthropic</option>
                        <option value="gemini">Google Gemini</option>
                        <option value="custom">Another one that works like OpenAI</option>
                      </select>
                    </div>
                    <Field label="Model" value={cfg.modelName} onChange={(v) => updateSlotField(slotKey, 'modelName', v)} />
                  </div>
                  <Field
                    label="Key"
                    type="password"
                    value={draftKeys[slotKey] || ''}
                    onChange={(v) => setDraftKeys((prev) => ({ ...prev, [slotKey]: v }))}
                    hint={cfg.hasKey ? `The saved key ends in ${cfg.last4}. Leave this empty to keep it.` : 'Stored encrypted, and never shown again.'}
                  />
                  <Field
                    label="Own address (optional)"
                    type="url"
                    value={cfg.customEndpoint}
                    onChange={(v) => updateSlotField(slotKey, 'customEndpoint', v)}
                    placeholder="https://models.example.com/v1"
                    hint={cfg.customEndpoint?.trim() || cfg.provider === 'custom' ? 'Whoever runs this address can read the code that is sent to it.' : undefined}
                  />
                  {test && <Notice kind={test.ok ? 'ok' : 'need'}>{test.message}</Notice>}
                  <div className="flex flex-wrap gap-3">
                    <button type="button" onClick={() => void handleSaveSlot(slotKey)} className="btn btn-gold">
                      Test and save
                    </button>
                    <button type="button" onClick={() => void handleTest(slotKey)} className="btn btn-quiet">
                      Only test
                    </button>
                    {cfg.hasKey && (
                      <button type="button" onClick={() => void handleRemoveKey(slotKey)} className="btn btn-need">
                        Remove key
                      </button>
                    )}
                  </div>
                </section>
              );
            })}

            {metrics && (
              <>
                <section>
                  <h2 className="font-title text-[22px] font-semibold">Cost per model</h2>
                  {metrics.models.length === 0 ? (
                    <p className="mt-3 text-soft">This fills up after your first shift.</p>
                  ) : (
                    <table className="table mt-3">
                      <tbody>
                        {metrics.models.map((m) => (
                          <tr key={m.model}>
                            <th scope="row">{m.model}</th>
                            <td className="tabular-nums">{m.tokens.toLocaleString()} tokens</td>
                            <td className="tabular-nums">${m.costUsd.toFixed(2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </section>
                <section>
                  <h2 className="font-title text-[22px] font-semibold">Success per rule</h2>
                  {metrics.rules.length === 0 ? (
                    <p className="mt-3 text-soft">This fills up after your first shift.</p>
                  ) : (
                    <table className="table mt-3">
                      <tbody>
                        {metrics.rules.map((r) => (
                          <tr key={r.rule}>
                            <th scope="row">{r.rule}</th>
                            <td className="tabular-nums">
                              {r.passed} of {r.total} fixed
                            </td>
                            <td className="tabular-nums">{r.passRate}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </section>
              </>
            )}
          </div>
        )}
      </StatePanel>
    </div>
  );
};

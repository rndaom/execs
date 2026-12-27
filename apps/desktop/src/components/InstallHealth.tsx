import { useCallback, useEffect, useRef, useState } from "react";
import type { Api } from "../lib/api";
import { invokeErrorMessage } from "../lib/bridge";
import { type HealthStatus, healthItems, type InstallHealth } from "../lib/health-ui";
import { PanelItem, PanelRows } from "../scene/panel/Panel";
import { foldAtSlashes } from "./AppSettingsParts";
import { Loading } from "./ui/Spinner";

const STATUS_COLOR: Record<HealthStatus, string> = {
  ok: "text-ok",
  attention: "text-warn",
  unknown: "text-ink-faint",
};

const STATUS_LABEL: Record<HealthStatus, string> = {
  ok: "OK",
  attention: "Needs attention",
  unknown: "Unknown",
};

/** Read-only: every retry here only reads again. */
export function InstallHealthPanel({ api }: { api: Pick<Api, "getInstallHealth"> }) {
  const [health, setHealth] = useState<InstallHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    try {
      const next = await api.getInstallHealth();
      if (id !== request.current) return;
      setHealth(next);
      setError(null);
    } catch (err) {
      if (id === request.current) setError(invokeErrorMessage(err));
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
    return () => {
      request.current += 1;
    };
  }, [load]);

  return (
    <div data-testid="install-health" aria-busy={loading}>
      {health ? (
        <PanelRows>
          {healthItems(health).map((item) => (
            <PanelItem
              key={item.id}
              testId={`health-${item.id}`}
              name={item.title}
              note={item.lines.map((line) => (
                <span key={line} className="block">
                  {foldAtSlashes(line)}
                </span>
              ))}
              end={
                <span className={`text-[13px] ${STATUS_COLOR[item.status]}`}>
                  {STATUS_LABEL[item.status]}
                </span>
              }
            />
          ))}
        </PanelRows>
      ) : loading ? (
        <p className="panel-note">
          <Loading>Checking…</Loading>
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="panel-note text-error">
          {error}
        </p>
      ) : null}
      <button
        type="button"
        className="panel-link mt-2"
        data-testid="health-refresh"
        disabled={loading}
        onClick={() => void load()}
      >
        {loading && health ? <Loading>Checking…</Loading> : "Refresh"}
      </button>
    </div>
  );
}

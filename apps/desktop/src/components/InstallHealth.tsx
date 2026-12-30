import { useCallback, useEffect, useRef, useState } from "react";
import type { Api } from "../lib/api";
import { invokeErrorMessage } from "../lib/bridge";
import { type HealthStatus, healthItems, type InstallHealth } from "../lib/health-ui";
import { PanelItem, PanelRows } from "../scene/panel/Panel";
import { foldAtSlashes, SettingsRow } from "./AppSettingsParts";
import { Loading } from "./ui/Spinner";

const STATUS_COLOR: Record<Exclude<HealthStatus, "ok">, string> = {
  attention: "text-warn",
  unknown: "text-ink-faint",
};

const STATUS_LABEL: Record<Exclude<HealthStatus, "ok">, string> = {
  attention: "Needs attention",
  unknown: "Unknown",
};

/** What is wrong with the setup. Read-only: every retry here only reads again. */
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

  const found = health
    ? healthItems(health).flatMap(({ status, ...item }) =>
        status === "ok" ? [] : [{ ...item, status }],
      )
    : [];
  const problems = found.filter(({ status }) => status === "attention").length;
  const value = error
    ? "Could not be read"
    : !health
      ? "Checking…"
      : problems > 0
        ? `${problems} ${problems === 1 ? "problem" : "problems"}`
        : found.length > 0
          ? "Not everything is known"
          : "No problems found";
  return (
    <SettingsRow
      name="Health"
      value={value}
      warn={error !== null || problems > 0}
      startOpen={error !== null || problems > 0}
    >
      <div data-testid="install-health" aria-busy={loading}>
        {found.length > 0 ? (
          <PanelRows>
            {found.map((item) => (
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
          {loading ? <Loading>Checking…</Loading> : "Check again"}
        </button>
      </div>
    </SettingsRow>
  );
}

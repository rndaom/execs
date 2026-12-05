import { Check } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { Wordmark } from "./ui/Wordmark";

export type OnboardingStep = {
  label: string;
  state: "complete" | "current" | "upcoming";
};

/**
 * The one frame the three onboarding screens share (finder, first-run existing,
 * setup wizard) so they read as the same family: wordmark, title, and content.
 */
export function OnboardingFrame({
  title,
  lede,
  width = "narrow",
  testId,
  steps,
  compact = false,
  headerRight,
  children,
  footer,
}: {
  title: string;
  lede?: string;
  /** A bounded setup workspace, independent of the customization sidebar. */
  width?: "narrow" | "wide";
  testId?: string;
  /** Reports confirmed setup state; these are not navigation controls. */
  steps?: readonly OnboardingStep[];
  /** Keep the longer preset/addon workspace close to its heading. */
  compact?: boolean;
  headerRight?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <section
      data-testid={testId}
      data-reveal="group"
      className={`flex w-full flex-col items-center ${
        width === "wide" ? "max-w-[880px]" : "max-w-[640px]"
      }`}
    >
      <div className="flex w-full items-center justify-between gap-3 border-b border-edge pb-4">
        <Wordmark target />
        {headerRight}
      </div>
      <div
        className={
          compact
            ? `mt-5 grid w-full items-center gap-4 ${steps ? "min-[900px]:grid-cols-[minmax(0,1fr)_380px]" : ""}`
            : "flex w-full flex-col items-center"
        }
      >
        <div className={compact ? "min-w-0" : "flex flex-col items-center"}>
          <h1 className={`t-pane max-w-[28ch] text-balance ${compact ? "" : "mt-6 text-center"}`}>
            {title}
          </h1>
          {lede ? (
            <p
              className={`t-body mt-2 max-w-[62ch] text-ink-muted ${compact ? "" : "text-center"}`}
            >
              {lede}
            </p>
          ) : null}
        </div>

        {steps ? (
          <ol
            aria-label="Setup progress"
            className={`flex w-full max-w-[640px] ${compact ? "" : "mt-5"}`}
          >
            {steps.map((step, index) => (
              <li
                key={step.label}
                aria-current={step.state === "current" ? "step" : undefined}
                className="relative flex min-w-0 flex-1 flex-col items-center gap-1 px-2 text-center"
              >
                {index < steps.length - 1 ? (
                  <span
                    aria-hidden="true"
                    className="absolute top-3.5 left-1/2 h-px w-full overflow-hidden bg-edge-strong"
                  >
                    {/* A finished step fills its line toward the next one. */}
                    {step.state === "complete" ? <span className="onboarding-step-fill" /> : null}
                  </span>
                ) : null}
                <span
                  aria-hidden="true"
                  className={`relative flex size-7 items-center justify-center rounded-full border text-[12px] font-medium transition-colors duration-150 ${
                    step.state === "complete"
                      ? "border-brand bg-[color-mix(in_srgb,var(--color-brand)_16%,var(--color-bg))] text-brand"
                      : step.state === "current"
                        ? "border-brand bg-bg text-ink"
                        : "border-edge-strong bg-bg text-ink-muted"
                  }`}
                >
                  {step.state === "complete" ? (
                    <Check size={13} weight="bold" className="onboarding-step-done" />
                  ) : (
                    index + 1
                  )}
                </span>
                <span className="t-meta text-ink">{step.label}</span>
                {/* The ring already shows the current step; the state is for screen readers. */}
                <span className="sr-only">
                  {step.state === "complete"
                    ? "Done"
                    : step.state === "current"
                      ? "Current step"
                      : "Upcoming"}
                </span>
              </li>
            ))}
          </ol>
        ) : null}
      </div>

      <div className="mt-5 w-full text-left">{children}</div>

      {footer ? <div className="mt-6 w-full">{footer}</div> : null}
    </section>
  );
}

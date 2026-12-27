import { Check } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { Wordmark } from "./ui/Wordmark";

export type OnboardingStep = {
  label: string;
  state: "complete" | "current" | "upcoming";
};

/** The frame around Deadlock's finder: wordmark, title, progress and content. */
export function OnboardingFrame({
  title,
  steps,
  headerRight,
  children,
}: {
  title: string;
  /** Reports confirmed setup state; these are not navigation controls. */
  steps?: readonly OnboardingStep[];
  headerRight?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section data-reveal="group" className="flex w-full max-w-[880px] flex-col items-center">
      <div className="flex w-full items-center justify-between gap-3 border-b border-edge pb-4">
        <Wordmark target />
        {headerRight}
      </div>
      <div className="flex w-full flex-col items-center">
        <div className="flex flex-col items-center">
          <h1 className="t-pane mt-6 max-w-[28ch] text-balance text-center">{title}</h1>
        </div>

        {steps ? (
          <ol aria-label="Setup progress" className="mt-5 flex w-full max-w-[640px]">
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
    </section>
  );
}

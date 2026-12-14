import { Component, type ReactNode } from "react";
import { Button } from "./Button";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

/**
 * Top-level React error boundary styled for the dark operations console.
 * Catches unhandled render exceptions and gives operators safe recovery
 * actions (Reload / Home) without exposing raw stack traces.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <main className="relative flex min-h-screen items-center justify-center bg-slate-950 p-6 text-slate-100">
        <div aria-hidden="true" className="dot-grid-bg" />
        <section
          role="alert"
          className="relative z-10 w-full max-w-md space-y-4 rounded-md border border-slate-800 bg-slate-900 p-6"
        >
          <div className="border-b border-dashed border-slate-800 pb-3">
            <p className="section-label-signal">CityWater · Recovery</p>
            <h1 className="mt-1 text-lg font-semibold tracking-tight text-slate-100">
              Something went wrong
            </h1>
          </div>
          <p className="text-sm text-slate-300">
            An unexpected display error interrupted this view. Reload the console or return to the
            home screen to continue.
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <Button type="button" onClick={() => window.location.reload()}>
              Reload
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                window.location.assign("/");
              }}
            >
              Home
            </Button>
          </div>
        </section>
      </main>
    );
  }
}

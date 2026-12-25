import { Component, type ErrorInfo, type ReactNode } from "react";
import { ScreenError } from "@/components/screen-error";
import { reportError } from "@/lib/sentry";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  failure: { error: unknown } | null;
}

/**
 * La última red: lo que truena FUERA de las pantallas (los proveedores de
 * `main.tsx`). Lo de una pantalla lo atrapa antes el enrutador, con la misma
 * `ScreenError`.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { failure: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { failure: { error } };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    reportError(error, info);
  }

  override render(): ReactNode {
    if (this.state.failure !== null) {
      return <ScreenError error={this.state.failure.error} />;
    }

    return this.props.children;
  }
}

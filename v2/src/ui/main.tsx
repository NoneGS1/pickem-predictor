import { Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App, STORE } from "./App";
import "./styles.css";

/** Shows the error instead of a blank page, with a way out if saved data is the cause. */
class Boundary extends Component<{ children: ReactNode }, { err: string | null }> {
  state = { err: null as string | null };
  static getDerivedStateFromError(e: unknown) { return { err: String(e instanceof Error ? e.stack || e.message : e) }; }
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div className="wrap">
        <h1>Something broke while drawing the page</h1>
        <p>Saved results from an earlier version can cause this. Clearing them usually fixes it.</p>
        <button className="btn danger" onClick={() => { try { localStorage.removeItem(STORE); } catch { /* ignore */ } location.reload(); }}>
          Clear saved data and reload</button>
        <pre className="small muted" style={{ whiteSpace: "pre-wrap" }}>{this.state.err}</pre>
      </div>
    );
  }
}
createRoot(document.getElementById("root")!).render(<Boundary><App /></Boundary>);

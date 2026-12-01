import React from 'react';

export default class ErrorBoundary extends React.Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <section role="alert" className="mx-auto my-16 max-w-md rounded-xl border border-yellow-500/30 p-6 text-center">
        <h1 className="text-xl font-semibold">This page could not load</h1>
        <p className="my-3">Reload the page to try again.</p>
        <button type="button" className="rounded-lg bg-yellow-500 px-4 py-2 font-semibold text-gray-950" onClick={() => window.location.reload()}>
          Reload page
        </button>
      </section>
    );
  }
}

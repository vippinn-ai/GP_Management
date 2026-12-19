import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./ErrorBoundary";
import "./styles.css";
import "./identity.css";

const showSample = new URLSearchParams(window.location.search).get("preview") === "tax-receipt";
const TaxReceiptPreview = React.lazy(() => import("./panels/TaxReceiptPreview"));

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      {showSample ? <React.Suspense fallback={null}><TaxReceiptPreview /></React.Suspense> : <App />}
    </ErrorBoundary>
  </React.StrictMode>
);

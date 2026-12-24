/**
 * @module mermaid-library
 * @description The Mermaid library of the pages, as the global `mermaid` (runs in the browser context).
 *
 * `mermaid-max` is Mermaid with its own plugins. The pages need them for HTML in labels
 * (`htmlLabels`, which each `initialize` call turns on), for math, and for the ELK layouts.
 */
import mermaid from '@mermaid-js/mermaid-max';

(globalThis as { mermaid?: unknown }).mermaid = mermaid;

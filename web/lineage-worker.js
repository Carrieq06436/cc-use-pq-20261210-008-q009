import { layoutGraph } from './lineage-layout.js';

self.addEventListener('message', event => {
  try {
    self.postMessage({ result: layoutGraph(event.data) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
});

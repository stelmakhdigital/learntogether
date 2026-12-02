// The smallest real plugin: it gets the tool arguments and the lesson phase,
// and nothing else. Copy the directory into the plugins folder the settings
// screen names, and it appears in the list on the next reload.
const { workerData, parentPort } = require("node:worker_threads");
parentPort.postMessage({
  ok: true,
  message: "эхо: " + String(workerData.args.text ?? "") + " [" + (workerData.ctx.phase ?? "?") + "]",
});

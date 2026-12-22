// The SDK logs room IDs, device keys and more at debug level, and resets each new
// logger to DEBUG, so levels alone do not stick. Drop everything below a warning
// at the point where log methods are built instead.
import loglevel from "loglevel";
import { logger } from "matrix-js-sdk/lib/logger.js";

const build = loglevel.methodFactory;
const quiet: loglevel.MethodFactory = (method, level, name) =>
  method === "warn" || method === "error" ? build(method, level, name) : () => {};

loglevel.methodFactory = quiet;
for (const log of [logger as unknown as loglevel.Logger, ...Object.values(loglevel.getLoggers())]) {
  log.methodFactory = quiet;
  log.rebuild();
}

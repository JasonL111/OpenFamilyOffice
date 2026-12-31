import express from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import { config } from "./config.js";
import { api } from "./routes.js";
import { ready } from "./readiness.js";
import { errorHandler, notFound } from "./middleware/error.js";

export function createApp() {
  const app = express();
  // Production API is reachable only through the bundled, single nginx hop.
  if (config.env === "production") app.set("trust proxy", 1);
  app.disable("etag");
  app.use(helmet());
  app.use((req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    // Reject cross-site requests before parsing the body. CLI requests
    // without cookies may omit Origin (e.g. login).
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      const origin = req.get("Origin");
      if ((origin !== undefined || req.headers.cookie) && origin !== config.webOrigin) {
        return res.status(403).json({ error: "Origin not permitted" });
      }
    }
    next();
  });
  app.use(cors({ origin: config.webOrigin, credentials: true }));
  app.use(express.json());
  app.use(cookieParser());

  // Container probe only. The web proxy forwards /api/ paths.
  app.get("/ready", async (_req, res) => {
    const ok = await ready();
    res.status(ok ? 200 : 503).json({ ok });
  });
  app.use("/api", api);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

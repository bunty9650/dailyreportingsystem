import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeReport, formatEmployeeMessage, toNumber, round } from "./analysis.js";
import { addAnalysisEntry, addReportEntry, getEmployeeHistory, getLatestReports, listAnalyses, listReports } from "./storage.js";
import { isSecretValid, normalizeSheetRow, normalizeWebhookPayload } from "./integrations.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const publicDir = path.join(projectRoot, "public");

async function loadEnvFile(filePath) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        continue;
      }

      const separatorIndex = trimmed.indexOf("=");
      if (separatorIndex === -1) {
        continue;
      }

      const key = trimmed.slice(0, separatorIndex).trim();
      let value = trimmed.slice(separatorIndex + 1).trim();

      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }

      if (key && process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  } catch {
    // Optional env file; ignore if missing.
  }
}

await loadEnvFile(path.join(projectRoot, "setting.env"));
await loadEnvFile(path.join(projectRoot, ".env"));

const PORT = Number(process.env.PORT || 3000);
const APP_NAME = process.env.APP_NAME || "AI Employee Monitoring System";
const INTEGRATION_SECRET = String(process.env.INTEGRATION_SECRET || "");
const WEBHOOK_PATH = String(process.env.WEBHOOK_PATH || "/api/webhooks/ingest");
const SHEET_WEBAPP_URL = String(process.env.SHEET_WEBAPP_URL || "");
const rootIndexPath = path.join(projectRoot, "index.html");

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8"
  });
  res.end(JSON.stringify(payload, null, 2));
}

function sendText(res, statusCode, content, contentType = "text/plain; charset=utf-8") {
  res.writeHead(statusCode, {
    "Content-Type": contentType
  });
  res.end(content);
}

async function readRequestBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.from(chunk));
  }

  const body = Buffer.concat(chunks).toString("utf8");
  return body ? JSON.parse(body) : {};
}

function normalizeReportInput(input) {
  return {
    employeeId: String(input.employeeId || "").trim(),
    name: String(input.name || "").trim(),
    date: String(input.date || new Date().toISOString().slice(0, 10)),
    callsMade: toNumber(input.callsMade),
    leadsGenerated: toNumber(input.leadsGenerated),
    conversions: toNumber(input.conversions),
    revenue: toNumber(input.revenue),
    problemsFaced: String(input.problemsFaced || "").trim(),
    remarks: String(input.remarks || "").trim()
  };
}

function extractBearerToken(headerValue = "") {
  const value = String(headerValue || "").trim();
  if (!value) {
    return "";
  }

  if (/^Bearer\s+/i.test(value)) {
    return value.replace(/^Bearer\s+/i, "").trim();
  }

  return value;
}

function isValidReport(report) {
  return Boolean(
    report.employeeId &&
      report.name &&
      report.date &&
      Number.isFinite(report.callsMade) &&
      Number.isFinite(report.leadsGenerated) &&
      Number.isFinite(report.conversions) &&
      Number.isFinite(report.revenue)
  );
}

async function analyzeAndPersistReport(input, meta = {}) {
  const normalized = normalizeReportInput(input);
  const history = await getEmployeeHistory(normalized.employeeId, 7);
  const savedReport = await addReportEntry({
    ...normalized,
    source: meta.source || normalized.source || "manual",
    origin: meta.origin || normalized.origin || "manual",
    raw: meta.raw || normalized.raw || null
  });
  const analysis = analyzeReport(savedReport, history);
  const employeeMessage = formatEmployeeMessage(savedReport, analysis);
  const analysisEntry = await addAnalysisEntry({
    id: savedReport.id,
    createdAt: new Date().toISOString(),
    employeeId: savedReport.employeeId,
    name: savedReport.name,
    date: savedReport.date,
    source: savedReport.source || meta.source || "manual",
    origin: savedReport.origin || meta.origin || "manual",
    score: analysis.score,
    likelyReason: analysis.likelyReason,
    summary: analysis.summary,
    actionSuggestions: analysis.actionSuggestions,
    strengths: analysis.strengths,
    issues: analysis.issues,
    trends: analysis.trends,
    employeeMessage
  });

  return { report: savedReport, analysis: analysisEntry, employeeMessage };
}

function aggregateSummary(reports, analyses) {
  const totalRevenue = reports.reduce((sum, item) => sum + toNumber(item.revenue), 0);
  const totalCalls = reports.reduce((sum, item) => sum + toNumber(item.callsMade), 0);
  const totalLeads = reports.reduce((sum, item) => sum + toNumber(item.leadsGenerated), 0);
  const totalConversions = reports.reduce((sum, item) => sum + toNumber(item.conversions), 0);

  const topPerformers = [...analyses]
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((item) => ({
      employeeId: item.employeeId,
      name: item.name,
      score: item.score,
      revenue: item.revenue
    }));

  const weakEmployees = [...analyses]
    .sort((a, b) => a.score - b.score)
    .slice(0, 5)
    .map((item) => ({
      employeeId: item.employeeId,
      name: item.name,
      score: item.score,
      issue: item.likelyReason
    }));

  const problemCounts = analyses.reduce((acc, item) => {
    const key = item.likelyReason || "No issue";
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});

  const commonProblems = Object.entries(problemCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([problem, count]) => ({ problem, count }));

  return {
    totalReports: reports.length,
    totalRevenue,
    totalCalls,
    totalLeads,
    totalConversions,
    averageScore: analyses.length
      ? round(analyses.reduce((sum, item) => sum + toNumber(item.score), 0) / analyses.length, 1)
      : 0,
    topPerformers,
    weakEmployees,
    commonProblems
  };
}

async function serveStaticFile(res, filePath) {
  try {
    const content = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const contentType =
      ext === ".html"
        ? "text/html; charset=utf-8"
        : ext === ".css"
          ? "text/css; charset=utf-8"
          : ext === ".js"
            ? "application/javascript; charset=utf-8"
            : "application/octet-stream";

    res.writeHead(200, { "Content-Type": contentType });
    res.end(content);
  } catch {
    sendText(res, 404, "Not found");
  }
}

async function fetchSheetStatsFromRemote() {
  if (!SHEET_WEBAPP_URL) {
    return null;
  }

  const response = await fetch(SHEET_WEBAPP_URL, {
    method: "GET",
    headers: {
      "accept": "application/json"
    }
  });

  if (!response.ok) {
    throw new Error(`Sheet web app returned ${response.status}`);
  }

  return response.json();
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const { pathname } = url;

    if (req.method === "GET" && pathname === "/health") {
      sendJson(res, 200, {
        ok: true,
        service: APP_NAME,
        timestamp: new Date().toISOString()
      });
      return;
    }

    if (req.method === "GET" && pathname === "/api/reports") {
      const reports = await listReports();
      sendJson(res, 200, { reports });
      return;
    }

    if (req.method === "GET" && pathname === "/api/analyses") {
      const analyses = await listAnalyses();
      sendJson(res, 200, { analyses });
      return;
    }

    if (req.method === "GET" && pathname === "/api/summary") {
      const reports = await listReports();
      const analyses = await listAnalyses();
      sendJson(res, 200, aggregateSummary(reports, analyses));
      return;
    }

    if (req.method === "GET" && pathname === "/api/sheet-stats") {
      try {
        const remote = await fetchSheetStatsFromRemote();
        if (remote) {
          sendJson(res, 200, remote);
          return;
        }
      } catch (error) {
        sendJson(res, 502, {
          ok: false,
          error: "Could not fetch remote Google Sheet stats.",
          message: error instanceof Error ? error.message : String(error)
        });
        return;
      }

      const reports = await listReports();
      const analyses = await listAnalyses();
      sendJson(res, 200, {
        ok: true,
        source: "local-cache",
        rows: reports,
        stats: aggregateSummary(reports, analyses)
      });
      return;
    }

    if (req.method === "GET" && pathname === "/api/integrations") {
      sendJson(res, 200, {
        webhookPath: WEBHOOK_PATH,
        requiresSecret: Boolean(INTEGRATION_SECRET),
        headers: {
          "x-ingest-secret": "your shared secret",
          "content-type": "application/json"
        },
        acceptedKinds: ["google-sheet", "n8n", "manual"],
        note: "Use Google Apps Script or n8n HTTP Request to POST normalized rows to this webhook."
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/analyze") {
      const payload = normalizeReportInput(await readRequestBody(req));

      if (!isValidReport(payload)) {
        sendJson(res, 400, {
          error: "Invalid payload. employeeId, name, date, callsMade, leadsGenerated, conversions, and revenue are required."
        });
        return;
      }

      const result = await analyzeAndPersistReport(payload, { source: "manual", origin: "api/analyze" });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "POST" && pathname === WEBHOOK_PATH) {
      const receivedSecret = extractBearerToken(req.headers["x-ingest-secret"]) || extractBearerToken(req.headers.authorization);
      if (!isSecretValid(INTEGRATION_SECRET, receivedSecret)) {
        sendJson(res, 401, { error: "Unauthorized webhook." });
        return;
      }

      const payload = await readRequestBody(req);
      const kind = String(payload.kind || payload.source || "webhook");
      const normalized =
        kind === "google-sheet" || payload.row || payload.range || payload.values
          ? normalizeSheetRow(payload.row || payload)
          : normalizeWebhookPayload(payload);

      if (!isValidReport(normalized)) {
        sendJson(res, 400, {
          error: "Invalid webhook payload. employeeId, name, callsMade, leadsGenerated, conversions, and revenue are required."
        });
        return;
      }

      const result = await analyzeAndPersistReport(normalized, {
        source: normalized.source || "webhook",
        origin: normalized.origin || kind,
        raw: payload
      });

      sendJson(res, 200, {
        ok: true,
        kind,
        ...result
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/seed") {
      const payload = await readRequestBody(req);
      const entries = Array.isArray(payload.entries) ? payload.entries : [];
      const results = [];

      for (const entry of entries) {
        const normalized = normalizeReportInput(entry);
        if (!isValidReport(normalized)) {
          continue;
        }

        const result = await analyzeAndPersistReport(normalized, { source: "seed", origin: "api/seed" });
        results.push(result);
      }

      sendJson(res, 200, { inserted: results.length, results });
      return;
    }

    if (req.method === "GET" && pathname === "/") {
      await serveStaticFile(res, rootIndexPath);
      return;
    }

    if (req.method === "GET" && pathname.startsWith("/public/")) {
      const relative = pathname.replace("/public/", "");
      await serveStaticFile(res, path.join(publicDir, relative));
      return;
    }

    if (req.method === "GET" && pathname === "/dashboard") {
      await serveStaticFile(res, rootIndexPath);
      return;
    }

    sendText(res, 404, "Not found");
  } catch (error) {
    sendJson(res, 500, {
      error: "Server error",
      message: error instanceof Error ? error.message : String(error)
    });
  }
});

server.listen(PORT, () => {
  console.log(`${APP_NAME} running on http://localhost:${PORT}`);
});

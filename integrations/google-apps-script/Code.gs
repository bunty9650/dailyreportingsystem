const WEBHOOK_URL = "http://localhost:3000/api/webhooks/ingest";
const INGEST_SECRET = "replace-with-a-shared-secret";
const SHEET_NAME = "Sheet1";
const SHEET_COLUMNS = [
  "date",
  "time",
  "manager",
  "leads",
  "calls",
  "connected_calls",
  "interested",
  "hot",
  "registration",
  "admissions",
  "sources",
  "prospects",
  "plan",
  "remarks",
  "name"
];

function createInstallableTrigger() {
  const ss = SpreadsheetApp.getActive();
  ScriptApp.newTrigger("onFormSubmitHandler")
    .forSpreadsheet(ss)
    .onFormSubmit()
    .create();
}

function onFormSubmitHandler(e) {
  const row = extractRowFromEvent(e);
  const payload = {
    kind: "google-sheet",
    source: "google-form",
    origin: "apps-script",
    timestamp: new Date().toISOString(),
    row: row
  };

  const response = UrlFetchApp.fetch(WEBHOOK_URL, {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify(payload),
    headers: {
      "x-ingest-secret": INGEST_SECRET
    },
    muteHttpExceptions: true
  });

  Logger.log(response.getResponseCode());
  Logger.log(response.getContentText());
}

function doGet(e) {
  try {
    const sheet = SpreadsheetApp.openById("11SdnTPhyiB9eir6UgIJs-9Wji8ubuvhOTESxft1y9ns").getSheetByName(SHEET_NAME);
    const values = sheet.getDataRange().getValues();
    if (!values || values.length === 0) {
      return jsonResponse({
        ok: true,
        rows: [],
        stats: emptyStats()
      });
    }

    const headerRow = values[0].map(function (cell) {
      return String(cell || "").trim().toLowerCase();
    });
    const looksLikeHeaderRow = headerRow.some(function (header) {
      return /date|time|manager|leads|calls|connected|interested|hot|registration|admissions|sources|prospects|plan|remarks|name/.test(header);
    });

    const rows = looksLikeHeaderRow
      ? values.slice(1).map(function (row) {
          var entry = {};
        values[0].forEach(function (header, index) {
          entry[String(header)] = row[index];
        });
          return normalizeSheetRow(entry);
      })
      : values.map(function (row) {
          return normalizeSheetArrayRow(row);
        });

    return jsonResponse({
      ok: true,
      rows: rows,
      stats: buildStats(rows)
    });
  } catch (error) {
    return jsonResponse({
      ok: false,
      error: error.message
    });
  }
}

function extractRowFromEvent(e) {
  const namedValues = (e && e.namedValues) || {};
  const values = (e && e.values) || [];
  const headers = Object.keys(namedValues);

  const row = {};
  headers.forEach(function (header) {
    const entry = namedValues[header];
    row[header] = Array.isArray(entry) ? entry[0] : entry;
  });

  if (!row.Timestamp && values.length > 0) {
    row.Timestamp = values[0];
  }

  return row;
}

function emptyStats() {
  return {
    totalRows: 0,
    totalLeads: 0,
    totalCalls: 0,
    totalConnectedCalls: 0,
    totalInterested: 0,
    totalHot: 0,
    totalRegistration: 0,
    totalAdmissions: 0,
    topManagers: [],
    latestRows: [],
    sourceBreakdown: {}
  };
}

function buildStats(rows) {
  var stats = emptyStats();

  rows.forEach(function (row) {
    stats.totalRows += 1;
    stats.totalLeads += toNumber(row.leads);
    stats.totalCalls += toNumber(row.calls);
    stats.totalConnectedCalls += toNumber(row.connected_calls);
    stats.totalInterested += toNumber(row.interested);
    stats.totalHot += toNumber(row.hot);
    stats.totalRegistration += toNumber(row.registration);
    stats.totalAdmissions += toNumber(row.admissions);

    var manager = String(row.manager || "Unknown");
    if (!stats.sourceBreakdown[manager]) {
      stats.sourceBreakdown[manager] = {
        manager: manager,
        reports: 0,
        leads: 0,
        calls: 0,
        connected_calls: 0,
        interested: 0,
        hot: 0,
        registration: 0,
        admissions: 0
      };
    }

    var bucket = stats.sourceBreakdown[manager];
    bucket.reports += 1;
    bucket.leads += toNumber(row.leads);
    bucket.calls += toNumber(row.calls);
    bucket.connected_calls += toNumber(row.connected_calls);
    bucket.interested += toNumber(row.interested);
    bucket.hot += toNumber(row.hot);
    bucket.registration += toNumber(row.registration);
    bucket.admissions += toNumber(row.admissions);
  });

  stats.topManagers = Object.keys(stats.sourceBreakdown)
    .map(function (key) {
      return stats.sourceBreakdown[key];
    })
    .sort(function (a, b) {
      return b.admissions - a.admissions || b.registration - a.registration || b.leads - a.leads;
    })
    .slice(0, 5);

  stats.latestRows = rows.slice(-10).reverse();
  return stats;
}

function normalizeSheetRow(entry) {
  return {
    date: String(entry.Date || entry.date || ""),
    time: String(entry.Time || entry.time || ""),
    manager: String(entry.manager || entry.Manager || ""),
    leads: toNumber(entry.leads || entry.Leads),
    calls: toNumber(entry.calls || entry.Calls),
    connected_calls: toNumber(entry.connected_calls || entry.connectedCalls || entry["connected_calls"]),
    interested: toNumber(entry.interested || entry.Interested),
    hot: toNumber(entry.hot || entry.Hot),
    registration: toNumber(entry.registration || entry.Registration),
    admissions: toNumber(entry.admissions || entry.Admissions),
    sources: String(entry.sources || entry.Sources || ""),
    prospects: String(entry.prospects || entry.Prospects || ""),
    plan: String(entry.plan || entry.Plan || ""),
    remarks: String(entry.remarks || entry.Remarks || ""),
    name: String(entry.name || entry.Name || "")
  };
}

function normalizeSheetArrayRow(row) {
  var entry = {};
  SHEET_COLUMNS.forEach(function (key, index) {
    entry[key] = row[index];
  });
  return normalizeSheetRow(entry);
}

function toNumber(value) {
  var n = Number(String(value || 0).replace(/,/g, "").trim());
  return isNaN(n) ? 0 : n;
}

function jsonResponse(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function testWebhook() {
  const sample = {
    kind: "google-sheet",
    source: "google-form",
    origin: "apps-script",
    row: {
      "Timestamp": new Date().toISOString(),
      "Employee ID": "EMP001",
      "Name": "Ravi Kumar",
      "Calls Made": 45,
      "Leads Generated": 12,
      "Conversions": 2,
      "Revenue": 18000,
      "Problems Faced": "Follow-up delay",
      "Remarks": "Had a slow start"
    }
  };

  const response = UrlFetchApp.fetch(WEBHOOK_URL, {
    method: "post",
    contentType: "application/json",
    payload: JSON.stringify(sample),
    headers: {
      "x-ingest-secret": INGEST_SECRET
    },
    muteHttpExceptions: true
  });

  Logger.log(response.getResponseCode());
  Logger.log(response.getContentText());
}

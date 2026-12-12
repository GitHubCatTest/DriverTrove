function csvEscape(value) {
  const text = value == null ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function htmlEscape(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function scanToCsv(scan) {
  const headers = ['Device name', 'Class', 'Manufacturer', 'Provider', 'Driver version', 'Driver date', 'INF', 'Signed', 'Signer', 'Status', 'Problem', 'Instance ID', 'Hardware IDs'];
  const rows = (scan.devices || []).map(device => [
    device.deviceName,
    device.deviceClass,
    device.manufacturer,
    device.provider,
    device.driverVersion,
    device.driverDate,
    device.infName,
    device.isSigned == null ? '' : device.isSigned ? 'yes' : 'no',
    device.signer,
    device.status,
    device.problemLabel,
    device.instanceId,
    (device.hardwareIds || []).join('; ')
  ]);
  return [headers, ...rows].map(row => row.map(csvEscape).join(',')).join('\r\n') + '\r\n';
}

function scanToHtml(scan) {
  const rows = (scan.devices || []).map(device => `
<tr>
  <td>${htmlEscape(device.deviceName)}</td>
  <td>${htmlEscape(device.deviceClass)}</td>
  <td>${htmlEscape(device.manufacturer)}</td>
  <td>${htmlEscape(device.driverVersion)}</td>
  <td>${htmlEscape(device.driverDate ? device.driverDate.slice(0, 10) : '')}</td>
  <td>${htmlEscape(device.problemLabel)}</td>
  <td><code>${htmlEscape(device.instanceId)}</code></td>
</tr>`).join('');
  const classItems = Object.entries(scan.summary?.classes || {}).map(([name, count]) => `<li>${htmlEscape(name)}: ${count}</li>`).join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DriverTrove hardware report</title>
<style>
body{font-family:Segoe UI,Arial,sans-serif;margin:32px;color:#172026;background:#f6f8f9}main{max-width:1180px;margin:auto}table{border-collapse:collapse;width:100%;background:white}th,td{border:1px solid #d5dde1;padding:8px;text-align:left;vertical-align:top}th{background:#e8eef1}code{font-family:Cascadia Mono,Consolas,monospace;font-size:.9em}.summary{display:flex;gap:16px;flex-wrap:wrap}.card{background:white;border:1px solid #d5dde1;padding:12px 16px;border-radius:8px}</style>
</head>
<body><main>
<h1>DriverTrove hardware report</h1>
<p>Generated ${htmlEscape(new Date().toISOString())} from scan ${htmlEscape(scan.scannedAt || '')}. This report contains hardware IDs intended for offline driver lookup.</p>
<section class="summary">
<div class="card"><strong>${scan.summary?.total || 0}</strong><br>Devices</div>
<div class="card"><strong>${scan.summary?.withDrivers || 0}</strong><br>With drivers</div>
<div class="card"><strong>${scan.summary?.problem || 0}</strong><br>Problem devices</div>
<div class="card"><strong>${scan.summary?.unsigned || 0}</strong><br>Unsigned drivers</div>
</section>
<h2>System</h2>
<p>${htmlEscape(scan.host?.manufacturer)} ${htmlEscape(scan.host?.model)} — ${htmlEscape(scan.host?.caption)} ${htmlEscape(scan.host?.displayVersion)} build ${htmlEscape(scan.host?.build)}</p>
<h2>Device classes</h2><ul>${classItems}</ul>
<h2>Devices</h2>
<table><thead><tr><th>Device</th><th>Class</th><th>Manufacturer</th><th>Version</th><th>Date</th><th>Status</th><th>Instance ID</th></tr></thead><tbody>${rows}</tbody></table>
</main></body></html>`;
}

function serializeReport(scan, format) {
  if (!scan) throw new Error('Run a system scan before exporting a report.');
  if (format === 'json') return { extension: 'json', mimeType: 'application/json', content: `${JSON.stringify(scan, null, 2)}\n` };
  if (format === 'csv') return { extension: 'csv', mimeType: 'text/csv', content: scanToCsv(scan) };
  if (format === 'html') return { extension: 'html', mimeType: 'text/html', content: scanToHtml(scan) };
  throw new Error('Report format must be json, csv, or html.');
}

module.exports = { serializeReport, scanToCsv, scanToHtml, csvEscape, htmlEscape };

const { execFile } = require('node:child_process');

function execFileAsync(file, args, options = {}) {
  return new Promise((resolve) => {
    execFile(file, args, {
      windowsHide: true,
      maxBuffer: options.maxBuffer || 32 * 1024 * 1024,
      timeout: options.timeoutMs || 120000,
      encoding: 'utf8'
    }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        code: typeof error?.code === 'number' ? error.code : (error ? 1 : 0),
        stdout: stdout || '',
        stderr: stderr || '',
        error: error ? error.message : null
      });
    });
  });
}

function runPowerShell(script, options = {}) {
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, code: 1, stdout: '', stderr: '', error: 'PowerShell execution is only supported on Windows.' });
  }
  return execFileAsync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy', 'Bypass',
    '-Command', script
  ], options);
}

function extractJsonPayload(stdout) {
  const text = String(stdout || '').trim();
  if (!text) throw new Error('PowerShell returned no JSON output');
  let sawJsonDelimiter = false;
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== '{' && text[start] !== '[') continue;
    sawJsonDelimiter = true;
    const closers = [];
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index += 1) {
      const char = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') {
        inString = true;
        continue;
      }
      if (char === '{') closers.push('}');
      else if (char === '[') closers.push(']');
      else if (char === '}' || char === ']') {
        if (closers.pop() !== char) break;
        if (!closers.length) {
          try {
            return JSON.parse(text.slice(start, index + 1));
          } catch {
            break;
          }
        }
      }
    }
  }
  throw new Error(sawJsonDelimiter ? 'PowerShell JSON output was incomplete or malformed' : 'PowerShell output did not contain JSON');
}

async function runPowerShellJson(script, options = {}) {
  const result = await runPowerShell(script, options);
  if (!result.stdout.trim()) {
    return { ...result, json: null, parseError: result.error || result.stderr || 'PowerShell returned no output' };
  }
  try {
    return { ...result, json: extractJsonPayload(result.stdout), parseError: null };
  } catch (error) {
    return { ...result, json: null, parseError: error.message };
  }
}

async function isElevated() {
  const script = '[bool](([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))';
  const result = await runPowerShell(script, { timeoutMs: 10000, maxBuffer: 1024 * 1024 });
  return result.stdout.trim().toLowerCase() === 'true';
}

function quotePowerShellSingle(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

module.exports = { execFileAsync, runPowerShell, runPowerShellJson, extractJsonPayload, isElevated, quotePowerShellSingle };

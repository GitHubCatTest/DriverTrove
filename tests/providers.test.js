const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const nvidia = require('../main/services/providers/nvidia');
const intel = require('../main/services/providers/intel');
const amd = require('../main/services/providers/amd');
const realtek = require('../main/services/providers/realtek');
const catalog = require('../main/services/providers/catalog');
const { extractZipText, listZipEntries } = require('../main/services/zip');

function device(overrides) {
  return {
    key: 'device-key',
    instanceId: 'PCI\\VEN_8086&DEV_2723\\1',
    deviceName: 'Intel(R) Wi-Fi 6 AX200 160MHz',
    deviceClass: 'NET',
    manufacturer: 'Intel',
    provider: 'Intel',
    driverVersion: '24.10.0.4',
    driverDate: '2025-01-01T00:00:00.000Z',
    hardwareIds: ['PCI\\VEN_8086&DEV_2723&SUBSYS_00848086&REV_1A'],
    compatibleIds: [],
    ...overrides
  };
}

test('NVIDIA lookup XML parser reads names, values, and parent IDs', () => {
  const xml = `<?xml version="1.0"?><LookupValueSearch><LookupValues><LookupValue RequiresProduct="True" ParentID="120"><Name>GeForce RTX 3060</Name><Value>942</Value></LookupValue></LookupValues></LookupValueSearch>`;
  assert.deepEqual(nvidia.parseLookupXml(xml), [{ name: 'GeForce RTX 3060', value: '942', parentId: '120' }]);
});

test('NVIDIA product matcher picks exact desktop GPU over notebook or Ti variants', () => {
  const series = [
    { name: 'GeForce RTX 30 Series', value: '120', parentId: '1' },
    { name: 'GeForce RTX 30 Series (Notebooks)', value: '123', parentId: '1' }
  ];
  const products = [
    { name: 'GeForce RTX 3060 Ti', value: '934', parentId: '120' },
    { name: 'GeForce RTX 3060', value: '942', parentId: '120' },
    { name: 'GeForce RTX 3060 Laptop GPU', value: '940', parentId: '123' }
  ];
  const matched = nvidia.matchProduct(device({ deviceName: 'NVIDIA GeForce RTX 3060', deviceClass: 'DISPLAY' }), products, series);
  assert.equal(matched.product.value, '942');
  assert.equal(matched.notebook, false);
});

test('NVIDIA comparison uses interpreted display branches', () => {
  assert.equal(nvidia.comparisonForNvidia('32.0.16.2147', '621.47').comparison, 'up-to-date');
  assert.equal(nvidia.comparisonForNvidia('32.0.16.2100', '621.47').comparison, 'update-available');
  assert.equal(nvidia.comparisonForNvidia('32.0.16.2147', '620.10').comparison, 'older-than-installed');
});

test('ZIP reader extracts Intel JSON fixture entries', () => {
  const buffer = fs.readFileSync(path.join(__dirname, 'fixtures', 'intel-dsa-sample.zip'));
  assert.deepEqual(listZipEntries(buffer).map(entry => entry.name).sort(), ['meta.json', 'software-configurations.json']);
  const configs = JSON.parse(extractZipText(buffer, 'software-configurations.json'));
  assert.equal(configs[0].Id, 1);
});

test('Intel matcher selects newer compatible package for exact wildcard hardware ID', () => {
  const scan = {
    host: { osDsaId: 'windows-11-26h2-64' },
    devices: [device()]
  };
  const configurations = [{
    Id: 1,
    Version: '24.20.2.1',
    DisplayReleaseDate: '2026-01-01T00:00:00Z',
    Name: 'Intel Wireless Wi-Fi Drivers for Intel Wi-Fi 6 AX200',
    Url: 'https://www.intel.com/example',
    IsBeta: false,
    Files: [{ Url: 'https://downloadmirror.intel.com/example.exe', Hash: 'e642b103562006c15d5ffac2157ff8728f7ac403', Size: 1024, OperatingSystems: ['windows-11-26h2-64'] }],
    Components: [{ Category: 'Wireless', Version: '24.20.2.1', DetectionType: 'Default', DetectionValues: ['VEN_8086&DEV_2723&SUBSYS_*8086'], OperatingSystemOverrides: ['windows-11-26h2-64'] }]
  }];
  const offers = intel.selectBestMatches(scan, configurations);
  assert.equal(offers.length, 1);
  assert.equal(offers[0].comparison, 'update-available');
  assert.equal(offers[0].downloadUrl, 'https://downloadmirror.intel.com/example.exe');
  assert.equal(offers[0].applicabilityScore >= 90, true);
});

test('AMD chipset detector recognizes motherboard chipset variants and parser extracts package metadata', () => {
  const scan = { host: { baseBoardProduct: 'PRIME B550M-A AC', model: 'G509' }, devices: [device({ deviceName: 'AMD Processor', manufacturer: 'Advanced Micro Devices' })] };
  assert.deepEqual(amd.detectAmdChipset(scan), {
    chipset: 'B550',
    socket: 'am4',
    pageUrl: 'https://www.amd.com/en/support/downloads/drivers.html/chipsets/am4/b550.html'
  });
  const html = `<article><h4>AMD Chipset Drivers</h4><strong>Revision Number</strong><p>8.11.26.148</p><strong>File Size</strong><p>79 MB</p><strong>Release Date</strong><p>2026-12-03</p><a href="https://drivers.amd.com/drivers/amd_chipset_software_8.11.26.148.exe">Download</a><a href="https://www.amd.com/en/resources/support-articles/release-notes/RN.html">Release Notes</a></article>`;
  const parsed = amd.parseAmdChipsetPage(html, 'https://www.amd.com/example');
  assert.equal(parsed.version, '8.11.26.148');
  assert.equal(parsed.downloadUrl, 'https://drivers.amd.com/drivers/amd_chipset_software_8.11.26.148.exe');
});

test('Realtek parser finds the normal NDIS package and compares conservatively', () => {
  const html = `<table><tr><td class="download-cell"><a href="/Download/ToDownload?mode=first&amp;type=direct&amp;downloadid=3613">Fast Download</a></td><td>Win10/Win11 Auto Installation Program (NDIS)</td><td>10.80.50</td><td>2026/10/05</td><td>5 MB</td></tr></table>`;
  const rows = realtek.parseRealtekNetworkRows(html);
  assert.equal(rows.length, 1);
  assert.equal(realtek.chooseNdisDriver(rows).version, '10.80.50');
  assert.equal(realtek.comparison('10.77.50.807', '10.80.50'), 'update-available');
  assert.equal(realtek.parseRealtekDate('2026/10/05'), '2026-10-05T00:00:00.000Z');
});

test('Microsoft Update Catalog parser extracts driver rows and exact hardware tokens', () => {
  const html = `<table><tr id="882c2caa-117b-4ded-a9b0-c5bc1355a3a4_R0"><td></td><td><a>NVIDIA Display Driver Update (32.0.16.1088)</a></td><td>Windows 11 Client, version 22H2 and later, Servicing Drivers</td><td>Drivers (Video)</td><td>7/21/2026</td><td>32.0.16.1088</td><td><span id="x_size">1178.6 MB</span><span id="x_originalSize">1235887641</span></td><td></td></tr></table>`;
  const rows = catalog.parseCatalogRows(html);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].updateId, '882c2caa-117b-4ded-a9b0-c5bc1355a3a4');
  assert.equal(rows[0].version, '32.0.16.1088');
  assert.equal(rows[0].sizeBytes, 1235887641);
  assert.equal(rows[0].size, '1178.6 MB');
  assert.equal(catalog.parseCatalogDate('7/21/2026'), '2026-07-21T00:00:00.000Z');
  assert.deepEqual(catalog.catalogQueryForDevice(device({ hardwareIds: ['PCI\\VEN_10DE&DEV_2504&SUBSYS_36563842&REV_A1'] })), {
    query: 'VEN_10DE&DEV_2504',
    kind: 'pci-device',
    specificity: 'vendor-device'
  });
});

test('Microsoft Update Catalog provider creates cautious offline offers without downloading packages', async () => {
  catalog._resetCache();
  const scan = {
    host: { caption: 'Microsoft Windows 11 Pro', displayVersion: '26H2' },
    devices: [device({
      key: 'nvidia-key',
      deviceName: 'NVIDIA GeForce RTX 3060',
      deviceClass: 'DISPLAY',
      manufacturer: 'NVIDIA',
      provider: 'NVIDIA',
      driverVersion: '32.0.16.2147',
      problemCode: 31,
      hardwareIds: ['PCI\\VEN_10DE&DEV_2504&SUBSYS_36563842&REV_A1']
    })]
  };
  const html = `<table><tr id="882c2caa-117b-4ded-a9b0-c5bc1355a3a4_R0"><td></td><td>NVIDIA Display Driver Update (32.0.16.1088)</td><td>Windows 11 Client, version 22H2 and later, Servicing Drivers</td><td>Drivers (Video)</td><td>7/21/2026</td><td>32.0.16.1088</td><td><span id="x_size">1178.6 MB</span><span id="x_originalSize">1235887641</span></td><td></td></tr></table>`;
  const result = await catalog.findOffers(scan, {
    fetchImpl: async url => {
      assert.equal(String(url).includes('VEN_10DE'), true);
      return { ok: true, status: 200, text: async () => html };
    }
  });
  assert.equal(result.errors.length, 0);
  assert.equal(result.offers.length, 1);
  assert.equal(result.offers[0].comparison, 'older-than-installed');
  assert.equal(result.offers[0].downloadUrl, null);
  assert.equal(result.offers[0].detailsUrl.includes('882c2caa'), true);
  assert.match(result.offers[0].warnings.join(' '), /does not automate/i);
  assert.equal(catalog.shouldIncludeCatalogOffer({ problemCode: 0 }, { comparison: 'older-than-installed' }), false);
  assert.equal(catalog.shouldIncludeCatalogOffer({ problemCode: 31 }, { comparison: 'older-than-installed' }), true);
});

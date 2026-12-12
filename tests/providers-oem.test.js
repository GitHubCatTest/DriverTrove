'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const lenovo = require('../main/services/providers/lenovo');
const dell = require('../main/services/providers/dell');
const hp = require('../main/services/providers/hp');

const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'oem');

function readFixture(name) {
  return fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf8');
}

// Offline fetchText: serves fixture XML for known catalog/descriptor URLs.
// Also records every URL requested so tests can assert that no driver
// binaries (.exe) are ever fetched.
function makeOfflineContext() {
  const requestedUrls = [];
  const routes = new Map([
    ['https://download.lenovo.com/catalog/20KH_win10.xml', 'lenovo-catalog-20kh-win10.xml'],
    ['https://download.lenovo.com/catalog/20KH_win11.xml', 'lenovo-catalog-empty.xml'],
    ['https://download.lenovo.com/pccbbs/mobiles/n23a201w_2_.xml', 'lenovo-pkg-audio.xml'],
    ['https://download.lenovo.com/pccbbs/mobiles/n1mwe10w_2_.xml', 'lenovo-pkg-wlan.xml'],
    ['https://download.lenovo.com/pccbbs/mobiles/n1cab02w_2_.xml', 'lenovo-pkg-unmatched.xml'],
    // Tampered entry: real XML content but the catalog lists a wrong checksum.
    ['https://download.lenovo.com/pccbbs/mobiles/tampered_2_.xml', 'lenovo-pkg-audio.xml']
  ]);
  const fetchText = async url => {
    requestedUrls.push(url);
    const fixture = routes.get(url);
    if (!fixture) {
      const error = new Error(`HTTP 404 for ${url}`);
      error.url = url;
      throw error;
    }
    return readFixture(fixture);
  };
  return { fetchText, requestedUrls };
}

function lenovoScan() {
  return {
    scannedAt: '2024-01-01T00:00:00.000Z',
    host: {
      manufacturer: 'LENOVO',
      model: '20KGS0DV01',
      systemSku: 'LENOVO_MT_20KH_BU_Think_FM_ThinkPad X1 Carbon 6th',
      caption: 'ThinkPad X1 Carbon 6th',
      version: '10.0.19045',
      build: '19045',
      displayVersion: '22H2',
      architecture: 'x64',
      osDsaId: '',
      machineName: 'TESTBOX'
    },
    devices: [
      {
        key: 'dev-audio',
        instanceId: 'HDAUDIO\\FUNC_01&VEN_10EC&DEV_0285&SUBSYS_17AA2264\\1',
        deviceName: 'Realtek High Definition Audio',
        deviceClass: 'MEDIA',
        manufacturer: 'Realtek',
        provider: 'Realtek',
        driverVersion: '6.0.1.8400',
        driverDate: '2018-01-15',
        infName: 'oem1.inf',
        signer: 'Realtek',
        isSigned: true,
        status: 'OK',
        problemCode: null,
        problemLabel: '',
        hardwareIds: [
          'HDAUDIO\\FUNC_01&VEN_10EC&DEV_0285&SUBSYS_17AA2264&REV_1000',
          'HDAUDIO\\FUNC_01&VEN_10EC&DEV_0285&SUBSYS_17AA2264'
        ],
        compatibleIds: ['HDAUDIO\\FUNC_01&VEN_10EC&DEV_0285'],
        missingDriver: false
      },
      {
        key: 'dev-wlan',
        instanceId: 'PCI\\VEN_8086&DEV_2526&SUBSYS_02E38086\\2',
        deviceName: 'Intel Wireless-AC 9560',
        deviceClass: 'NET',
        manufacturer: 'Intel',
        provider: 'Intel',
        driverVersion: '22.10.0.7',
        driverDate: '2020-01-10',
        infName: 'oem2.inf',
        signer: 'Intel',
        isSigned: true,
        status: 'OK',
        problemCode: null,
        problemLabel: '',
        hardwareIds: [
          'PCI\\VEN_8086&DEV_2526&SUBSYS_02E38086&REV_29',
          'PCI\\VEN_8086&DEV_2526&SUBSYS_02E38086'
        ],
        compatibleIds: ['PCI\\VEN_8086&DEV_2526'],
        missingDriver: false
      },
      {
        key: 'dev-graphics',
        instanceId: 'PCI\\VEN_8086&DEV_3E9B\\3',
        deviceName: 'Intel UHD Graphics 620',
        deviceClass: 'DISPLAY',
        manufacturer: 'Intel',
        provider: '',
        driverVersion: '',
        driverDate: null,
        infName: '',
        signer: '',
        isSigned: null,
        status: 'Error',
        problemCode: 28,
        problemLabel: 'drivers not installed',
        hardwareIds: ['PCI\\VEN_8086&DEV_3E9B&SUBSYS_226417AA'],
        compatibleIds: [],
        missingDriver: true
      }
    ],
    summary: { total: 3, withDrivers: 2, problem: 1, unsigned: 0, classes: {}, healthScore: 60 },
    warnings: []
  };
}

// ---------------------------------------------------------------------------
// lenovo: pure XML + parsing helpers
// ---------------------------------------------------------------------------

test('lenovo parseXml handles nesting, attributes, CDATA and entities', () => {
  const doc = lenovo.parseXml('<a x="1&amp;2"><b>text</b><c><![CDATA[PCI\\VEN_8086&DEV_1]]></c><d/></a>');
  const root = doc.children[0];
  assert.equal(root.name, 'a');
  assert.equal(root.attributes.x, '1&2');
  assert.equal(root.children[0].text.trim(), 'text');
  assert.equal(root.children[1].text, 'PCI\\VEN_8086&DEV_1'); // CDATA: raw ampersand preserved
  assert.equal(root.children[2].name, 'd');
});

test('lenovo parseCatalogXml extracts locations, categories and checksums', () => {
  const catalog = lenovo.parseCatalogXml(readFixture('lenovo-catalog-20kh-win10.xml'));
  assert.equal(catalog.count, 4);
  assert.equal(catalog.entries.length, 4);
  const audio = catalog.entries[0];
  assert.equal(audio.location, 'https://download.lenovo.com/pccbbs/mobiles/n23a201w_2_.xml');
  assert.equal(audio.category, 'Audio');
  assert.equal(audio.checksumType, 'sha256');
  assert.match(audio.checksum, /^[0-9a-f]{64}$/);
});

test('lenovo parseCatalogXml rejects unexpected shapes', () => {
  assert.throws(() => lenovo.parseCatalogXml('<notapackage/>'), /packages/);
});

test('lenovo parsePackageDescriptor extracts applicability and file metadata', () => {
  const pkg = lenovo.parsePackageDescriptor(readFixture('lenovo-pkg-audio.xml'));
  assert.equal(pkg.id, 'n23a201w');
  assert.equal(pkg.version, '6.0.1.8422');
  assert.equal(pkg.title, 'Realtek High Definition Audio Driver - 10 [64]');
  assert.equal(pkg.releaseDate, '2018-06-05');
  assert.ok(pkg.osTokens.includes('WIN10'));
  assert.deepEqual(pkg.addressWidths, [64]);
  assert.ok(pkg.pnpIds.some(id => /VEN_10EC&DEV_0285&SUBSYS_17AA2264/i.test(id)));
  assert.equal(pkg.installer.name, 'n23a201w.exe');
  assert.equal(pkg.installer.sha256, '2689162cdd320c2ae8d36cab991894f7800b4810d0e49b6dd914df7ea13c1f1f');
  assert.equal(pkg.installer.size, 144468816);
  assert.equal(pkg.readme.name, 'n23a201w.txt');
  assert.equal(pkg.detectInstall.version, '6.0.1.8422');
});

test('lenovo extractMachineType reads LENOVO_MT sku pattern first', () => {
  const result = lenovo.extractMachineType({
    systemSku: 'LENOVO_MT_20KH_BU_Think_FM_ThinkPad X1 Carbon 6th',
    model: '20KGS0DV01'
  });
  assert.equal(result.machineType, '20KH');
  assert.equal(result.source, 'systemSku');
});

test('lenovo extractMachineType falls back to MTM-style model strings', () => {
  const result = lenovo.extractMachineType({ systemSku: '', model: '20KGS0DV01' });
  assert.equal(result.machineType, '20KG');
  assert.equal(result.source, 'model');
});

test('lenovo extractMachineType returns null for unrecognizable hosts', () => {
  const result = lenovo.extractMachineType({ systemSku: 'XPS 13 9310', model: 'XPS 13 9310' });
  assert.equal(result.machineType, null);
  assert.ok(result.clues.length > 0);
});

test('lenovo deriveOsFamily maps build numbers conservatively', () => {
  assert.equal(lenovo.deriveOsFamily({ build: '22631' }), 'win11');
  assert.equal(lenovo.deriveOsFamily({ build: '22000' }), 'win11');
  assert.equal(lenovo.deriveOsFamily({ build: '19045' }), 'win10');
  assert.equal(lenovo.deriveOsFamily({ build: '10240' }), 'win10');
  assert.equal(lenovo.deriveOsFamily({ build: '9600' }), null);
  assert.equal(lenovo.deriveOsFamily({ build: 'not-a-number' }), null);
  assert.equal(lenovo.deriveOsFamily({}), null);
});

// ---------------------------------------------------------------------------
// lenovo: matching + scoring helpers
// ---------------------------------------------------------------------------

test('lenovo classifyIdMatch tiers reflect match quality', () => {
  const exact = lenovo.classifyIdMatch(
    'PCI\\VEN_8086&DEV_2526&SUBSYS_02E38086',
    'PCI\\VEN_8086&DEV_2526&SUBSYS_02E38086'
  );
  assert.equal(exact.tier, 'exact');

  const subsys = lenovo.classifyIdMatch(
    'PCI\\VEN_8086&DEV_2526&SUBSYS_02E38086',
    'PCI\\VEN_8086&DEV_2526&SUBSYS_02E38086&REV_29'
  );
  assert.equal(subsys.tier, 'subsystem-exact');

  const vendorOnly = lenovo.classifyIdMatch(
    'PCI\\VEN_8086&DEV_2526',
    'PCI\\VEN_8086&DEV_2526&SUBSYS_02E38086&REV_29'
  );
  assert.equal(vendorOnly.tier, 'vendor-device');

  const mismatchSubsys = lenovo.classifyIdMatch(
    'PCI\\VEN_8086&DEV_2526&SUBSYS_02E38086',
    'PCI\\VEN_8086&DEV_2526&SUBSYS_11111111'
  );
  assert.equal(mismatchSubsys, null);

  const differentDevice = lenovo.classifyIdMatch(
    'PCI\\VEN_8086&DEV_2526',
    'PCI\\VEN_8086&DEV_9999'
  );
  assert.equal(differentDevice, null);
});

test('lenovo matchPackageToDevice prefers exact hardware ids over compatible ids', () => {
  const device = lenovoScan().devices[0];
  const match = lenovo.matchPackageToDevice(
    ['HDAUDIO\\FUNC_01&VEN_10EC&DEV_0285&SUBSYS_17AA2264'],
    device
  );
  assert.ok(match);
  assert.equal(match.tier, 'exact');
  assert.equal(match.viaCompatibleId, false);
  assert.ok(match.score >= 0.95);

  const compatibleOnly = lenovo.matchPackageToDevice(
    ['HDAUDIO\\FUNC_01&VEN_10EC&DEV_0285'],
    device
  );
  assert.ok(compatibleOnly);
  assert.ok(compatibleOnly.score < 0.95, 'compatible-only match should be discounted');
});

test('lenovo matchPackageToDevice returns null when nothing matches', () => {
  const device = lenovoScan().devices[0];
  assert.equal(lenovo.matchPackageToDevice(['PCI\\VEN_1022&DEV_DEAD'], device), null);
  assert.equal(lenovo.matchPackageToDevice([], device), null);
});

test('lenovo osMatches and archMatches evaluate applicability tokens', () => {
  assert.equal(lenovo.osMatches(['WIN10', 'WIN10-PRO'], 'win10').matched, true);
  assert.equal(lenovo.osMatches(['WIN10', 'WIN10.*'], 'win11').matched, false);
  assert.equal(lenovo.osMatches(['WIN10', 'WIN11'], 'win11').matched, true);
  assert.equal(lenovo.osMatches([], 'win10').matched, null);

  assert.equal(lenovo.archMatches([64], 'x64').matched, true);
  assert.equal(lenovo.archMatches([64], 'x86').matched, false);
  assert.equal(lenovo.archMatches([], 'x64').matched, null);
});

test('lenovo compareOfferVersions only reports updates when comparable', () => {
  const pkg = { version: '6.0.1.8422', releaseDate: '2018-06-05', detectInstall: {} };
  const older = lenovo.compareOfferVersions({ driverVersion: '6.0.1.8400', driverDate: '2018-01-15' }, pkg);
  assert.equal(older.comparison, 'update-available');

  const same = lenovo.compareOfferVersions({ driverVersion: '6.0.1.8422', driverDate: '2018-04-12' }, pkg);
  assert.equal(same.comparison, 'up-to-date');

  const newer = lenovo.compareOfferVersions({ driverVersion: '6.0.1.9000', driverDate: '2019-01-01' }, pkg);
  assert.equal(newer.comparison, 'older-than-installed');

  const garbage = lenovo.compareOfferVersions({ driverVersion: 'n/a', driverDate: null }, { version: 'not-dotted', detectInstall: {} });
  assert.equal(garbage.comparison, 'unknown');
});

test('lenovo resolvePackageFileUrl derives sibling URLs and refuses non-HTTPS', () => {
  assert.equal(
    lenovo.resolvePackageFileUrl('https://download.lenovo.com/pccbbs/mobiles/n23a201w_2_.xml', 'n23a201w.exe'),
    'https://download.lenovo.com/pccbbs/mobiles/n23a201w.exe'
  );
  assert.equal(lenovo.resolvePackageFileUrl('http://download.lenovo.com/x.xml', 'a.exe'), null);
  assert.equal(lenovo.resolvePackageFileUrl(null, 'a.exe'), null);
});

// ---------------------------------------------------------------------------
// lenovo: end-to-end offline scan
// ---------------------------------------------------------------------------

test('lenovo findOffers produces normalized offers offline without touching binaries', async () => {
  const context = makeOfflineContext();
  const result = await lenovo.findOffers(lenovoScan(), context);

  assert.deepEqual(result.errors, []);
  assert.equal(result.offers.length, 2, 'audio and wlan packages should match; chipset and tampered entries should not');

  // The only network traffic allowed is small XML metadata.
  assert.ok(context.requestedUrls.length > 0);
  assert.ok(context.requestedUrls.every(url => url.startsWith('https://')), 'all requests must be HTTPS');
  assert.ok(context.requestedUrls.every(url => url.endsWith('.xml')), 'no driver binaries may be downloaded');
  assert.ok(context.requestedUrls.every(url => !/\.exe/i.test(url)), 'never fetch .exe payloads');

  const checksumNotice = result.notices.find(n => /checksum/i.test(n));
  assert.ok(checksumNotice, 'tampered descriptor should produce a checksum notice');

  const audio = result.offers.find(o => o.deviceKey === 'dev-audio');
  assert.ok(audio);
  assert.equal(audio.provider, 'lenovo');
  assert.equal(audio.sourceKind, 'oem-catalog');
  assert.equal(audio.version, '6.0.1.8422');
  assert.equal(audio.comparison, 'update-available');
  assert.equal(audio.installedVersion, '6.0.1.8400');
  assert.equal(audio.hash, 'sha256:2689162cdd320c2ae8d36cab991894f7800b4810d0e49b6dd914df7ea13c1f1f');
  assert.equal(audio.size, '144468816');
  assert.equal(audio.downloadUrl, 'https://download.lenovo.com/pccbbs/mobiles/n23a201w.exe');
  assert.equal(audio.detailsUrl, 'https://download.lenovo.com/pccbbs/mobiles/n23a201w.txt');
  assert.equal(audio.releaseDate, '2018-06-05T00:00:00.000Z');
  assert.equal(audio.whql, null, 'WHQL status must never be invented');
  assert.ok(audio.applicabilityScore >= 0.9);
  assert.ok(audio.confidence >= 80);
  assert.ok(audio.reasons.some(r => /20KH/.test(r)), 'reasons should cite the machine type match');
  assert.match(audio.id, /^lenovo:n23a201w:dev-audio$/);

  const wlan = result.offers.find(o => o.deviceKey === 'dev-wlan');
  assert.ok(wlan);
  assert.equal(wlan.comparison, 'up-to-date');
  assert.equal(wlan.version, '22.10.0.7');

  // Nothing should be offered for the unmatched graphics device.
  assert.equal(result.offers.find(o => o.deviceKey === 'dev-graphics'), undefined);

  // Offers sorted by applicability score descending.
  for (let i = 1; i < result.offers.length; i += 1) {
    assert.ok(result.offers[i - 1].applicabilityScore >= result.offers[i].applicabilityScore);
  }
});

test('lenovo findOffers emits a notice instead of offers for non-Lenovo hosts', async () => {
  const scan = lenovoScan();
  scan.host.manufacturer = 'Dell Inc.';
  const result = await lenovo.findOffers(scan, makeOfflineContext());
  assert.equal(result.offers.length, 0);
  assert.ok(result.notices.some(n => /not Lenovo/i.test(n)));
});

test('lenovo findOffers emits a notice when machine type cannot be determined', async () => {
  const scan = lenovoScan();
  scan.host.systemSku = 'ThinkPad';
  scan.host.model = 'ThinkPad X1 Carbon';
  scan.host.caption = 'ThinkPad';
  const result = await lenovo.findOffers(scan, makeOfflineContext());
  assert.equal(result.offers.length, 0);
  assert.ok(result.notices.some(n => /machine type/i.test(n)));
});

test('lenovo findOffers emits a notice for unsupported OS families', async () => {
  const scan = lenovoScan();
  scan.host.build = '9200';
  const result = await lenovo.findOffers(scan, makeOfflineContext());
  assert.equal(result.offers.length, 0);
  assert.ok(result.notices.some(n => /OS family/i.test(n)));
});

test('lenovo findOffers reports errors rather than throwing when catalog fetch fails', async () => {
  const scan = lenovoScan();
  scan.host.systemSku = 'LENOVO_MT_9999_BU_Think_FM_Test';
  scan.host.model = '';
  const result = await lenovo.findOffers(scan, makeOfflineContext());
  assert.equal(result.offers.length, 0);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].provider, 'lenovo');
});

test('lenovo supports() requires a Lenovo manufacturer and extractable machine type', () => {
  assert.equal(lenovo.supports(lenovoScan()), true);
  const dellScan = lenovoScan();
  dellScan.host.manufacturer = 'Dell Inc.';
  assert.equal(lenovo.supports(dellScan), false);
  const noMtm = lenovoScan();
  noMtm.host.systemSku = 'unknown';
  noMtm.host.model = 'unknown';
  noMtm.host.caption = 'unknown';
  assert.equal(lenovo.supports(noMtm), false);
});

// ---------------------------------------------------------------------------
// dell / hp: detection-only conservative modules
// ---------------------------------------------------------------------------

test('dell module detects Dell hosts and returns notices instead of fake offers', async () => {
  const scan = lenovoScan();
  scan.host.manufacturer = 'Dell Inc.';
  scan.host.model = 'Latitude 5420';
  scan.host.systemSku = 'ABCD123';
  assert.equal(dell.supports(scan), true);

  const result = await dell.findOffers(scan);
  assert.equal(result.offers.length, 0, 'Dell provider must never fabricate offers');
  assert.deepEqual(result.errors, []);
  assert.ok(result.notices.some(n => /CAB/i.test(n)), 'notice should explain the CAB catalog limitation');
  assert.ok(result.notices.some(n => /Latitude 5420/.test(n)), 'notice should cite the model clue');
});

test('dell supports() is false for non-Dell hosts', () => {
  assert.equal(dell.supports(lenovoScan()), false);
  assert.equal(dell.isDellHost({ manufacturer: 'Dell Inc.' }), true);
});

test('dell extractMachineClues treats 7-char SKU as possible service tag only', () => {
  const clues = dell.extractMachineClues({ manufacturer: 'Dell Inc.', model: 'Latitude 5420', systemSku: 'ABCD123' });
  assert.equal(clues.possibleServiceTag, 'ABCD123');
  const nonTag = dell.extractMachineClues({ manufacturer: 'Dell Inc.', model: 'XPS 13', systemSku: 'Not a tag at all' });
  assert.equal(nonTag.possibleServiceTag, null);
});

test('hp module detects HP hosts and returns notices instead of fake offers', async () => {
  const scan = lenovoScan();
  scan.host.manufacturer = 'HP';
  scan.host.model = 'HP EliteBook 840 G8 Notebook PC';
  assert.equal(hp.supports(scan), true);

  const result = await hp.findOffers(scan);
  assert.equal(result.offers.length, 0, 'HP provider must never fabricate offers');
  assert.deepEqual(result.errors, []);
  assert.ok(result.notices.some(n => /platform/i.test(n)), 'notice should explain the platform-id limitation');
  assert.ok(result.notices.some(n => /EliteBook/.test(n)));
});

test('hp isHpHost covers common manufacturer spellings', () => {
  assert.equal(hp.isHpHost({ manufacturer: 'Hewlett-Packard' }), true);
  assert.equal(hp.isHpHost({ manufacturer: 'HP Inc.' }), true);
  assert.equal(hp.isHpHost({ manufacturer: 'HP' }), true);
  assert.equal(hp.isHpHost({ manufacturer: 'LENOVO' }), false);
  assert.equal(hp.supports(lenovoScan()), false);
});

test('hp extractMachineClues identifies product lines', () => {
  const clues = hp.extractMachineClues({ manufacturer: 'HP', model: 'HP EliteBook 840 G8 Notebook PC' });
  assert.equal(clues.productLine, 'EliteBook');
  const none = hp.extractMachineClues({ manufacturer: 'HP', model: '0000' });
  assert.equal(none.productLine, null);
});

// ---------------------------------------------------------------------------
// provider module contract shape
// ---------------------------------------------------------------------------

test('all OEM providers expose the documented module contract', () => {
  for (const provider of [lenovo, dell, hp]) {
    assert.equal(typeof provider.name, 'string');
    assert.equal(typeof provider.displayName, 'string');
    assert.equal(typeof provider.supports, 'function');
    assert.equal(typeof provider.findOffers, 'function');
  }
});

test('lenovo offers conform to the DriverOffer shape with nulls for unknowns', async () => {
  const context = makeOfflineContext();
  const result = await lenovo.findOffers(lenovoScan(), context);
  const keys = [
    'id', 'deviceKey', 'deviceName', 'provider', 'sourceKind', 'title', 'version',
    'displayVersion', 'releaseDate', 'detailsUrl', 'downloadUrl', 'hash', 'size',
    'channel', 'confidence', 'applicabilityScore', 'whql', 'comparison',
    'installedVersion', 'reasons', 'warnings'
  ];
  for (const offer of result.offers) {
    for (const key of keys) assert.ok(key in offer, `offer missing key ${key}`);
    assert.ok(['update-available', 'up-to-date', 'older-than-installed', 'unknown'].includes(offer.comparison));
    assert.ok(Array.isArray(offer.reasons) && offer.reasons.length > 0);
    assert.ok(Array.isArray(offer.warnings));
    assert.ok(typeof offer.confidence === 'number' && offer.confidence >= 0 && offer.confidence <= 100);
    assert.ok(typeof offer.applicabilityScore === 'number' && offer.applicabilityScore >= 0 && offer.applicabilityScore <= 1);
  }
});

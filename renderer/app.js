(() => {
  'use strict';

  const DEFAULT_SETTINGS = {
    safeMode: true,
    includeMicrosoftDrivers: false,
    scanOnLaunch: true
  };

  const REQUIRED_METHODS = [
    'scanSystem',
    'scanUpdates',
    'scanWindowsUpdates',
    'chooseBackupDirectory',
    'createBackup',
    'createRestorePoint',
    'rollbackDriver',
    'installInf',
    'chooseInf',
    'exportReport',
    'openExternal',
    'openCatalogSearch',
    'revealPath',
    'downloadOffer',
    'getSettings',
    'setSettings',
    'getActivity',
    'getEnvironment'
  ];

  const CLASS_LABELS = {
    Bluetooth: 'Bluetooth',
    Biometric: 'Biometric',
    Camera: 'Camera',
    Display: 'Display adapter',
    HDC: 'Storage controller',
    HIDClass: 'Human interface',
    IMAGE: 'Imaging',
    MEDIA: 'Audio / media',
    Mouse: 'Pointer',
    Net: 'Network',
    Printer: 'Printer',
    System: 'System device',
    USB: 'USB controller',
    Unknown: 'Unknown class'
  };

  const state = {
    activePage: 'overview',
    bridgeMode: 'checking',
    scan: null,
    scanLoading: false,
    scanError: null,
    updateResult: null,
    updatesLoading: false,
    updatesError: null,
    windowsResult: null,
    windowsLoading: false,
    windowsError: null,
    offerBusy: new Set(),
    downloadedOffers: new Map(),
    deviceFilters: {
      query: '',
      className: 'all',
      status: 'all'
    },
    selectedDeviceKey: null,
    backupDirectory: '',
    backupBusy: null,
    backupLog: [],
    install: {
      infPath: '',
      stageOnly: true,
      confirmation: '',
      busy: false
    },
    rollback: {
      deviceKey: '',
      confirmation: '',
      busy: false
    },
    exportBusy: null,
    exportLog: [],
    settings: { ...DEFAULT_SETTINGS },
    settingsLoaded: false,
    settingsError: null,
    activity: [],
    activityLoading: false,
    activityError: null,
    activityFilter: 'all',
    environment: null,
    lastDrawerFocus: null
  };

  const el = {};

  function $(selector, root = document) {
    return root.querySelector(selector);
  }

  function $$(selector, root = document) {
    return Array.from(root.querySelectorAll(selector));
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[character]));
  }

  function escapeAttribute(value) {
    return escapeHtml(value);
  }

  function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function asArray(value) {
    return Array.isArray(value) ? value : [];
  }

  function asNumber(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function compactText(value, fallback = 'Unknown') {
    if (value === null || value === undefined || value === '') {
      return fallback;
    }
    return String(value);
  }

  function truncate(value, length = 24) {
    const text = compactText(value, '');
    if (text.length <= length) {
      return text;
    }
    return `${text.slice(0, Math.max(0, length - 1))}…`;
  }

  function formatDateTime(value) {
    if (!value) {
      return 'Not recorded';
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return String(value);
    }
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short'
    }).format(date);
  }

  function formatDate(value) {
    if (!value) {
      return 'Unknown date';
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return String(value);
    }
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date);
  }

  function formatBytes(bytes) {
    const number = Number(bytes);
    if (!Number.isFinite(number) || number <= 0) {
      return compactText(bytes, 'Unknown size');
    }
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let size = number;
    let unit = 0;
    while (size >= 1024 && unit < units.length - 1) {
      size /= 1024;
      unit += 1;
    }
    return `${size.toFixed(size >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
  }

  function normalizeError(error, detail) {
    return {
      ok: false,
      error: compactText(error, 'Unknown error'),
      ...(detail ? { detail: String(detail) } : {})
    };
  }

  function isFailure(result) {
    return !result || result.ok !== true;
  }

  function failureText(result, fallback = 'The action could not be completed.') {
    if (!result) {
      return fallback;
    }
    const error = compactText(result.error, fallback);
    if (!result.detail) {
      return error;
    }
    const firstLine = String(result.detail).split(/\r?\n/).find(Boolean) || '';
    if (!firstLine || error.includes(firstLine) || firstLine.includes(error)) {
      return error;
    }
    return `${error} — ${truncate(firstLine, 220)}`;
  }

  function classLabel(className) {
    return CLASS_LABELS[className] || compactText(className, 'Unknown class');
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function iconUse(name) {
    return `<svg aria-hidden="true"><use href="#icon-${name}"></use></svg>`;
  }

  function createMockScan() {
    const scannedAt = nowIso();
    const devices = [
      {
        key: 'pci-display-nvidia-a1000',
        instanceId: 'PCI\\VEN_10DE&DEV_25B9&SUBSYS_22F117AA\\4&2F0C8A11&0&0008',
        deviceName: 'NVIDIA RTX A1000 Laptop GPU',
        deviceClass: 'Display',
        manufacturer: 'NVIDIA',
        provider: 'NVIDIA',
        driverVersion: '31.0.15.5222',
        driverDate: '2024-11-12T00:00:00.000Z',
        infName: 'oem42.inf',
        signer: 'Microsoft Windows Hardware Compatibility Publisher',
        isSigned: true,
        status: 'OK',
        problemCode: null,
        problemLabel: 'Working properly',
        hardwareIds: [
          'PCI\\VEN_10DE&DEV_25B9&SUBSYS_22F117AA',
          'PCI\\VEN_10DE&DEV_25B9&CC_030000'
        ],
        compatibleIds: ['PCI\\VEN_10DE&DEV_25B9', 'PCI\\CC_0300'],
        missingDriver: false
      },
      {
        key: 'pci-net-intel-ax211',
        instanceId: 'PCI\\VEN_8086&DEV_51F0&SUBSYS_00948086\\3&11583659&0&A3',
        deviceName: 'Intel Wi-Fi 6E AX211 160MHz',
        deviceClass: 'Net',
        manufacturer: 'Intel Corporation',
        provider: 'Intel',
        driverVersion: '23.70.2.1',
        driverDate: '2025-01-08T00:00:00.000Z',
        infName: 'oem57.inf',
        signer: 'Microsoft Windows Hardware Compatibility Publisher',
        isSigned: true,
        status: 'OK',
        problemCode: null,
        problemLabel: 'Working properly',
        hardwareIds: [
          'PCI\\VEN_8086&DEV_51F0&SUBSYS_00948086',
          'PCI\\VEN_8086&DEV_51F0&CC_028000'
        ],
        compatibleIds: ['PCI\\VEN_8086&DEV_51F0', 'PCI\\CC_0280'],
        missingDriver: false
      },
      {
        key: 'usb-media-realtek-audio',
        instanceId: 'USB\\VID_0BDA&PID_4C52&MI_00\\6&1A2B3C4D&0&0000',
        deviceName: 'Realtek USB Audio',
        deviceClass: 'MEDIA',
        manufacturer: 'Realtek Semiconductor Corp.',
        provider: 'Realtek',
        driverVersion: '6.3.9600.2345',
        driverDate: '2024-08-19T00:00:00.000Z',
        infName: 'oem31.inf',
        signer: 'Microsoft Windows Hardware Compatibility Publisher',
        isSigned: true,
        status: 'OK',
        problemCode: null,
        problemLabel: 'Working properly',
        hardwareIds: ['USB\\VID_0BDA&PID_4C52&REV_0100&MI_00', 'USB\\VID_0BDA&PID_4C52&MI_00'],
        compatibleIds: ['USB\\Class_01&SubClass_01', 'USB\\Class_01'],
        missingDriver: false
      },
      {
        key: 'usb-bluetooth-intel',
        instanceId: 'USB\\VID_8087&PID_0033\\5&19D17E1&0&10',
        deviceName: 'Intel Bluetooth',
        deviceClass: 'Bluetooth',
        manufacturer: 'Intel Corporation',
        provider: 'Intel',
        driverVersion: '23.60.0.4',
        driverDate: '2024-12-03T00:00:00.000Z',
        infName: 'oem61.inf',
        signer: 'Microsoft Windows Hardware Compatibility Publisher',
        isSigned: true,
        status: 'OK',
        problemCode: null,
        problemLabel: 'Working properly',
        hardwareIds: ['USB\\VID_8087&PID_0033&REV_0001', 'USB\\VID_8087&PID_0033'],
        compatibleIds: ['USB\\Class_E0&SubClass_01&Prot_01'],
        missingDriver: false
      },
      {
        key: 'hid-synaptics-touchpad',
        instanceId: 'HID\\SYNA801E&COL01\\5&21DD4EA&0&0000',
        deviceName: 'Synaptics HID TouchPad',
        deviceClass: 'HIDClass',
        manufacturer: 'Synaptics',
        provider: 'Synaptics',
        driverVersion: '19.5.35.73',
        driverDate: '2024-04-17T00:00:00.000Z',
        infName: 'oem19.inf',
        signer: 'Microsoft Windows Hardware Compatibility Publisher',
        isSigned: true,
        status: 'OK',
        problemCode: null,
        problemLabel: 'Working properly',
        hardwareIds: ['HID\\SYNA801E&Col01', 'HID_DEVICE_SYSTEM_MOUSE'],
        compatibleIds: ['HID_DEVICE'],
        missingDriver: false
      },
      {
        key: 'pci-usb-xhci',
        instanceId: 'PCI\\VEN_8086&DEV_51ED&SUBSYS_22F117AA\\3&11583659&0&A0',
        deviceName: 'Intel USB 3.10 eXtensible Host Controller',
        deviceClass: 'USB',
        manufacturer: 'Intel Corporation',
        provider: 'Microsoft',
        driverVersion: '10.0.26100.2454',
        driverDate: '2024-10-01T00:00:00.000Z',
        infName: 'usbxhci.inf',
        signer: 'Microsoft Windows',
        isSigned: true,
        status: 'OK',
        problemCode: null,
        problemLabel: 'Working properly',
        hardwareIds: ['PCI\\VEN_8086&DEV_51ED&SUBSYS_22F117AA', 'PCI\\VEN_8086&DEV_51ED&CC_0C0330'],
        compatibleIds: ['PCI\\CC_0C03'],
        missingDriver: false
      },
      {
        key: 'storage-samsung-pm9a1',
        instanceId: 'PCI\\VEN_144D&DEV_A80A&SUBSYS_A801144D\\4&39B52AA&0&0000',
        deviceName: 'Samsung PM9A1 NVMe Controller',
        deviceClass: 'HDC',
        manufacturer: 'Samsung Electronics',
        provider: 'Microsoft',
        driverVersion: '10.0.26100.1150',
        driverDate: '2024-06-21T00:00:00.000Z',
        infName: 'stornvme.inf',
        signer: 'Microsoft Windows',
        isSigned: true,
        status: 'OK',
        problemCode: null,
        problemLabel: 'Working properly',
        hardwareIds: ['PCI\\VEN_144D&DEV_A80A&SUBSYS_A801144D', 'PCI\\VEN_144D&DEV_A80A&CC_010802'],
        compatibleIds: ['PCI\\CC_0108'],
        missingDriver: false
      },
      {
        key: 'usb-camera-integrated',
        instanceId: 'USB\\VID_04F2&PID_B74A&MI_00\\6&2A9C10E&0&0000',
        deviceName: 'Integrated Camera',
        deviceClass: 'IMAGE',
        manufacturer: 'Chicony Electronics',
        provider: '',
        driverVersion: '',
        driverDate: null,
        infName: '',
        signer: '',
        isSigned: null,
        status: 'Error',
        problemCode: 28,
        problemLabel: 'The drivers for this device are not installed',
        hardwareIds: ['USB\\VID_04F2&PID_B74A&REV_1014&MI_00', 'USB\\VID_04F2&PID_B74A&MI_00'],
        compatibleIds: ['USB\\Class_0E&SubClass_03&Prot_00'],
        missingDriver: true
      },
      {
        key: 'acpi-system-chipset',
        instanceId: 'ACPI\\INTC1085\\3&11583659&0',
        deviceName: 'Intel Serial IO GPIO Host Controller',
        deviceClass: 'System',
        manufacturer: 'Intel Corporation',
        provider: 'Intel',
        driverVersion: '30.100.2419.18',
        driverDate: '2024-09-26T00:00:00.000Z',
        infName: 'oem25.inf',
        signer: 'Microsoft Windows Hardware Compatibility Publisher',
        isSigned: true,
        status: 'OK',
        problemCode: null,
        problemLabel: 'Working properly',
        hardwareIds: ['ACPI\\INTC1085', '*INTC1085'],
        compatibleIds: ['ACPI\\PNP0C50'],
        missingDriver: false
      },
      {
        key: 'acpi-biometric-goodix',
        instanceId: 'USB\\VID_27C6&PID_55B4\\5&19D17E1&0&6',
        deviceName: 'Goodix Fingerprint',
        deviceClass: 'Biometric',
        manufacturer: 'Goodix Technology',
        provider: 'Goodix',
        driverVersion: '3.1.28.112',
        driverDate: '2023-11-07T00:00:00.000Z',
        infName: 'oem11.inf',
        signer: 'Unknown publisher',
        isSigned: null,
        status: 'Warning',
        problemCode: 45,
        problemLabel: 'Currently, this hardware device is not connected to the computer',
        hardwareIds: ['USB\\VID_27C6&PID_55B4&REV_0100', 'USB\\VID_27C6&PID_55B4'],
        compatibleIds: ['USB\\Class_FF&SubClass_00&Prot_00'],
        missingDriver: false
      },
      {
        key: 'acpi-microsoft-system',
        instanceId: 'ACPI_HAL\\PNP0C08\\0',
        deviceName: 'Microsoft ACPI-Compliant System',
        deviceClass: 'System',
        manufacturer: 'Microsoft',
        provider: 'Microsoft',
        driverVersion: '10.0.26100.1',
        driverDate: '2024-04-01T00:00:00.000Z',
        infName: 'acpi.inf',
        signer: 'Microsoft Windows',
        isSigned: true,
        status: 'OK',
        problemCode: null,
        problemLabel: 'Working properly',
        hardwareIds: ['ACPI_HAL', 'ACPI\\PNP0C08'],
        compatibleIds: ['*PNP0C08'],
        missingDriver: false
      },
      {
        key: 'print-canon-generic',
        instanceId: 'SWD\\PRINTENUM\\{8B8B37F6-134D-4D26-9B31-431D09687A10}',
        deviceName: 'Canon office printer queue',
        deviceClass: 'Printer',
        manufacturer: 'Canon',
        provider: 'Microsoft',
        driverVersion: '10.0.26100.1882',
        driverDate: '2024-09-11T00:00:00.000Z',
        infName: 'prnms009.inf',
        signer: 'Microsoft Windows',
        isSigned: false,
        status: 'OK',
        problemCode: null,
        problemLabel: 'Working properly',
        hardwareIds: ['PRINTENUM\\CanonOffice7700Series', 'WSDPRINT\\CanonOffice7700Series'],
        compatibleIds: ['PRINTENUM\\GenericPrint'],
        missingDriver: false
      }
    ];

    const classes = devices.reduce((accumulator, device) => {
      const key = device.deviceClass || 'Unknown';
      accumulator[key] = (accumulator[key] || 0) + 1;
      return accumulator;
    }, {});

    return {
      scannedAt,
      host: {
        manufacturer: 'LENOVO',
        model: 'ThinkPad T14 Gen 3',
        systemSku: '21CF003WUS',
        caption: 'Microsoft Windows 11 Pro',
        version: '10.0.26100',
        build: '26100.3194',
        displayVersion: '24H2',
        architecture: 'x64',
        osDsaId: 'WIN11-24H2-X64-21CF003WUS',
        machineName: 'FIELDTECH-14'
      },
      devices,
      summary: {
        total: devices.length,
        withDrivers: devices.filter((device) => !device.missingDriver).length,
        problem: devices.filter((device) => device.problemCode !== null).length,
        unsigned: devices.filter((device) => device.isSigned !== true).length,
        classes,
        healthScore: 78
      },
      warnings: [
        'One imaging device has no installed driver. Exact hardware IDs are available for catalog review.',
        'Two devices have unsigned or unverified driver provenance. Treat broad vendor packages as review items.',
        'This scan is read-only. Backup and restore actions are separate operations.'
      ]
    };
  }

  function createMockUpdateResult() {
    return {
      generatedAt: nowIso(),
      offers: [
        {
          id: 'nvidia-a1000-55222',
          deviceKey: 'pci-display-nvidia-a1000',
          deviceName: 'NVIDIA RTX A1000 Laptop GPU',
          provider: 'NVIDIA driver catalog',
          sourceKind: 'oem-vendor-catalog',
          title: 'NVIDIA RTX/Quadro Production Branch Driver',
          version: '31.0.15.5222',
          displayVersion: '552.22',
          releaseDate: '2024-11-12T00:00:00.000Z',
          detailsUrl: 'https://www.nvidia.com/download/driverResults.aspx/224941/en-us/',
          downloadUrl: 'https://example.invalid/drivers/nvidia-a1000-55222.cab',
          hash: 'SHA256:8F1D0A0D217C0D6E2C5D29CDBA74E56F0B8F7C1C35C690CE5A4D1AB0D0A55D94',
          size: '812 MB',
          channel: 'Production Branch / WHQL',
          confidence: 91,
          applicabilityScore: 94,
          whql: true,
          comparison: 'up-to-date',
          installedVersion: '31.0.15.5222',
          reasons: [
            'Exact PCI vendor and device ID match',
            'Subsystem ID matches this Lenovo system configuration',
            'Windows 11 x64 target matches the host operating system',
            'WHQL-signed production branch package'
          ],
          warnings: []
        },
        {
          id: 'intel-ax211-23704',
          deviceKey: 'pci-net-intel-ax211',
          deviceName: 'Intel Wi-Fi 6E AX211 160MHz',
          provider: 'Intel driver catalog',
          sourceKind: 'hardware-vendor-catalog',
          title: 'Intel Wireless Wi-Fi Drivers for Windows 11',
          version: '23.80.0.7',
          displayVersion: '23.80.0.7',
          releaseDate: '2025-02-18T00:00:00.000Z',
          detailsUrl: 'https://www.intel.com/content/www/us/en/download/19351/',
          downloadUrl: 'https://example.invalid/drivers/intel-wireless-23.80.0.7.zip',
          hash: 'SHA256:2EA3CD2456BA0C31EEC4E5A372342449C6A23AD0B7EAFA908CA87D9DEDF65E87',
          size: '78 MB',
          channel: 'Stable / WHQL',
          confidence: 87,
          applicabilityScore: 89,
          whql: true,
          comparison: 'update-available',
          installedVersion: '23.70.2.1',
          reasons: [
            'Exact PCI hardware ID match for AX211',
            'Windows 11 x64 support explicitly listed',
            'Offer version is newer than the installed version',
            'Stable channel package is WHQL signed'
          ],
          warnings: [
            'OEM customizations for Lenovo wireless features were not confirmed from this metadata alone'
          ]
        },
        {
          id: 'lenovo-system-interface-11070',
          deviceKey: 'acpi-system-chipset',
          deviceName: 'Lenovo System Interface Foundation',
          provider: 'Lenovo System Update catalog',
          sourceKind: 'oem-system-catalog',
          title: 'Lenovo System Interface Foundation Driver',
          version: '1.1.27.0',
          displayVersion: '1.1.27.0',
          releaseDate: '2025-01-21T00:00:00.000Z',
          detailsUrl: 'https://support.lenovo.com/us/en/downloads/ds104970',
          downloadUrl: 'https://example.invalid/drivers/lenovo-sif-1.1.27.0.exe',
          hash: null,
          size: '14 MB',
          channel: 'OEM stable',
          confidence: 82,
          applicabilityScore: 83,
          whql: null,
          comparison: 'unknown',
          installedVersion: null,
          reasons: [
            'Lenovo system SKU matches the OEM catalog machine type',
            'Windows 11 x64 is listed as a supported operating system'
          ],
          warnings: [
            'No directly comparable installed version was found',
            'This package affects OEM management components rather than a single visible device'
          ]
        },
        {
          id: 'realtek-usb-audio-11470',
          deviceKey: 'usb-media-realtek-audio',
          deviceName: 'Realtek USB Audio',
          provider: 'Realtek catalog mirror',
          sourceKind: 'hardware-vendor-catalog',
          title: 'Realtek USB Audio Class Driver',
          version: '6.3.9600.2391',
          displayVersion: '6.3.9600.2391',
          releaseDate: '2025-01-07T00:00:00.000Z',
          detailsUrl: null,
          downloadUrl: 'https://example.invalid/drivers/realtek-usb-audio-2391.cab',
          hash: null,
          size: '32 MB',
          channel: 'Vendor metadata',
          confidence: 66,
          applicabilityScore: 69,
          whql: null,
          comparison: 'update-available',
          installedVersion: '6.3.9600.2345',
          reasons: [
            'USB vendor and product ID match',
            'Reported version is newer than the installed version'
          ],
          warnings: [
            'Subsystem-specific OEM customization was not proven',
            'WHQL status is not present in the catalog metadata'
          ]
        },
        {
          id: 'generic-universal-audio-pack',
          deviceKey: 'usb-media-realtek-audio',
          deviceName: 'Realtek USB Audio',
          provider: 'Generic driver aggregation feed',
          sourceKind: 'generic-aggregator',
          title: 'Universal high-definition audio driver collection',
          version: '10.0.44.0',
          displayVersion: '2025 collection',
          releaseDate: '2025-02-01T00:00:00.000Z',
          detailsUrl: null,
          downloadUrl: 'https://example.invalid/drivers/universal-audio-collection.zip',
          hash: null,
          size: '420 MB',
          channel: 'Generic package',
          confidence: 24,
          applicabilityScore: 31,
          whql: null,
          comparison: 'unknown',
          installedVersion: '6.3.9600.2345',
          reasons: [
            'Audio class overlap only; no exact hardware ID match was proven',
            'The package targets multiple unrelated audio device families'
          ],
          warnings: [
            'Generic bundle: not automatically applicable to this machine',
            'No exact subsystem ID, OEM machine match, or hash evidence is available',
            'Do not install unless a technician manually verifies the INF entries'
          ]
        },
        {
          id: 'chicony-camera-oem-10142',
          deviceKey: 'usb-camera-integrated',
          deviceName: 'Integrated Camera',
          provider: 'Lenovo System Update catalog',
          sourceKind: 'oem-system-catalog',
          title: 'Integrated Camera Driver for Windows 11',
          version: '10.0.26100.142',
          displayVersion: '10.0.26100.142',
          releaseDate: '2024-12-10T00:00:00.000Z',
          detailsUrl: 'https://support.lenovo.com/us/en/downloads/ds550147',
          downloadUrl: 'https://example.invalid/drivers/chicony-camera-10142.cab',
          hash: 'SHA256:41BBA9C07A746E2F0A3D3D2551C08EA5366811230126AA51A1E7C0D04D220CB0',
          size: '21 MB',
          channel: 'OEM stable',
          confidence: 84,
          applicabilityScore: 86,
          whql: true,
          comparison: 'unknown',
          installedVersion: null,
          reasons: [
            'Exact USB vendor and product ID match',
            'Lenovo machine type is in the OEM applicability list',
            'The device currently reports a missing driver'
          ],
          warnings: [
            'No installed version exists for comparison; validate the device after installation'
          ]
        }
      ],
      notices: [
        'Offers are metadata candidates. DriverTrove does not execute or install vendor packages automatically.',
        'Low-confidence or generic packages remain visible for auditability but are not treated as correct.'
      ],
      errors: [
        {
          provider: 'Generic driver aggregation feed',
          message: 'Feed metadata is incomplete; entries are retained only for manual review.'
        }
      ],
      summary: {
        total: 6,
        updatesAvailable: 2,
        upToDate: 1,
        reviewRequired: 3,
        highConfidence: 3
      }
    };
  }

  function createMockWindowsResult() {
    return {
      success: true,
      scannedAt: nowIso(),
      error: null,
      updates: [
        {
          updateId: '8f5fc154-2db3-4f10-a251-4a47f4c76d01',
          title: 'Intel Corporation - Bluetooth - 23.70.3.5',
          deviceName: 'Intel Bluetooth',
          provider: 'Intel Corporation',
          version: '23.70.3.5',
          releaseDate: '2025-01-29T00:00:00.000Z',
          size: 17400000,
          isDriver: true
        },
        {
          updateId: 'f7d4e6bb-43a2-45f6-a3a4-c748ab50bb42',
          title: 'Microsoft driver update for Intel USB 3.10 eXtensible Host Controller',
          deviceName: 'Intel USB 3.10 eXtensible Host Controller',
          provider: 'Microsoft',
          version: '10.0.26100.2605',
          releaseDate: '2025-02-05T00:00:00.000Z',
          size: 8200000,
          isDriver: true
        }
      ]
    };
  }

  function createMockActivity() {
    const now = Date.now();
    return [
      {
        id: 'act-1004',
        timestamp: new Date(now - 9 * 60 * 1000).toISOString(),
        type: 'scan',
        title: 'System scan completed',
        message: '12 devices enumerated; 2 problem or disconnected devices require review.',
        status: 'success'
      },
      {
        id: 'act-1003',
        timestamp: new Date(now - 27 * 60 * 1000).toISOString(),
        type: 'update',
        title: 'Vendor catalogs checked',
        message: '6 candidate offers found; 3 require manual applicability review.',
        status: 'warning'
      },
      {
        id: 'act-1002',
        timestamp: new Date(now - 62 * 60 * 1000).toISOString(),
        type: 'backup',
        title: 'Driver backup created',
        message: 'Backup copied to external service media. Restore point was created separately.',
        status: 'success'
      },
      {
        id: 'act-1001',
        timestamp: new Date(now - 3 * 60 * 60 * 1000).toISOString(),
        type: 'export',
        title: 'Offline report exported',
        message: 'HTML report saved for technician review.',
        status: 'info'
      }
    ];
  }

  const mockDb = {
    scan: createMockScan(),
    updateResult: createMockUpdateResult(),
    windowsResult: createMockWindowsResult(),
    settings: { ...DEFAULT_SETTINGS, backupDirectory: '', lastBackupAt: null, lastRestorePointAt: null },
    activity: createMockActivity(),
    backupDirectory: '',
    exportCounter: 0
  };

  function mockSuccess(payload = {}) {
    return { ok: true, ...payload };
  }

  function mockFailure(error, detail) {
    return normalizeError(error, detail);
  }

  function pushMockActivity(type, title, message, status = 'info') {
    mockDb.activity.unshift({
      id: `mock-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      timestamp: nowIso(),
      type,
      title,
      message,
      status
    });
    mockDb.activity = mockDb.activity.slice(0, 80);
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  const mockBridge = {
    async scanSystem() {
      await wait(680);
      mockDb.scan.scannedAt = nowIso();
      pushMockActivity('scan', 'System scan completed', `${mockDb.scan.summary.total} devices enumerated in read-only mode.`, 'success');
      return mockSuccess({ scan: deepClone(mockDb.scan) });
    },

    async scanUpdates() {
      await wait(920);
      mockDb.updateResult.generatedAt = nowIso();
      pushMockActivity('update', 'Vendor update scan completed', 'Catalog evidence refreshed; manual review flags retained.', 'success');
      return mockSuccess({ result: deepClone(mockDb.updateResult) });
    },

    async scanWindowsUpdates() {
      await wait(760);
      mockDb.windowsResult.scannedAt = nowIso();
      pushMockActivity('update', 'Windows Update scan completed', `${mockDb.windowsResult.updates.length} driver updates reported by Windows Update.`, 'success');
      return mockSuccess({ result: deepClone(mockDb.windowsResult) });
    },

    async chooseBackupDirectory() {
      await wait(280);
      mockDb.backupDirectory = 'D:\\DriverTroveBackups';
      return mockSuccess({ canceled: false, path: mockDb.backupDirectory });
    },

    async createBackup() {
      await wait(1050);
      if (!mockDb.backupDirectory) {
        return mockFailure('No backup directory is selected.', 'Choose a destination before creating a backup.');
      }
      mockDb.settings.lastBackupAt = nowIso();
      const backup = {
        path: `${mockDb.backupDirectory}\\backup-${new Date().toISOString().slice(0, 10)}`,
        createdAt: mockDb.settings.lastBackupAt,
        deviceCount: mockDb.scan.summary.withDrivers,
        sizeBytes: 1744830464,
        method: 'Export-WindowsDriver compatible copy'
      };
      pushMockActivity('backup', 'Driver backup created', `${backup.deviceCount} driver packages copied to ${backup.path}.`, 'success');
      return mockSuccess({ backup });
    },

    async createRestorePoint() {
      await wait(900);
      mockDb.settings.lastRestorePointAt = nowIso();
      const restorePoint = {
        description: 'DriverTrove pre-service restore point',
        createdAt: mockDb.settings.lastRestorePointAt,
        sequenceNumber: 421,
        status: 'created'
      };
      pushMockActivity('backup', 'Restore point created', 'Windows System Restore accepted the pre-service checkpoint.', 'success');
      return mockSuccess({ restorePoint });
    },

    async rollbackDriver(args = {}) {
      await wait(760);
      const device = mockDb.scan.devices.find((candidate) => candidate.key === args.deviceKey);
      if (!device) {
        return mockFailure('Device not found in the current scan.', 'Run a system scan and choose the device again.');
      }
      if (args.confirmation !== 'ROLLBACK') {
        return mockFailure('Confirmation text did not match.', 'Type ROLLBACK exactly before rolling back a driver.');
      }
      const result = {
        instanceId: device.instanceId,
        deviceName: device.deviceName,
        attemptedAt: nowIso(),
        succeeded: true,
        needReboot: true,
        safety: 'Mock result only. No driver was changed.'
      };
      pushMockActivity('install', 'Driver rollback simulated', `${device.deviceName}: mock rollback completed; restart would be required.`, 'warning');
      return mockSuccess({ result });
    },

    async installInf(args = {}) {
      await wait(820);
      if (!args.infPath) {
        return mockFailure('No INF file was selected.');
      }
      if (args.confirmation !== 'INSTALL') {
        return mockFailure('Confirmation text did not match.', 'Type INSTALL exactly before running a manual install.');
      }
      if (mockDb.settings.safeMode) {
        const backupTime = Date.parse(mockDb.settings.lastBackupAt || '');
        if (!Number.isFinite(backupTime) || Date.now() - backupTime > 24 * 60 * 60 * 1000) {
          return mockFailure('Safe Mode requires a recent driver backup.', 'Create a driver export backup within the last 24 hours before manual INF servicing.');
        }
      }
      const result = {
        infPath: args.infPath,
        stageOnly: Boolean(args.stageOnly),
        installedAt: nowIso(),
        status: args.stageOnly ? 'staged' : 'installed',
        message: args.stageOnly
          ? 'Package was added to the driver store only. No device was reassigned.'
          : 'Package was installed. Verify device status before continuing.'
      };
      pushMockActivity('install', args.stageOnly ? 'INF staged' : 'INF installed', result.message, args.stageOnly ? 'warning' : 'error');
      return mockSuccess({ result });
    },

    async chooseInf() {
      await wait(240);
      return mockSuccess({ canceled: false, path: 'C:\\Drivers\\manual\\chicony-camera\\camera.inf' });
    },

    async exportReport(format) {
      await wait(520);
      if (!['json', 'csv', 'html'].includes(format)) {
        return mockFailure('Unsupported report format.', `Expected json, csv, or html; received ${format}.`);
      }
      mockDb.exportCounter += 1;
      const path = `C:\\Users\\Example\\Documents\\DriverTrove-report-${new Date().toISOString().slice(0, 10)}.${format}`;
      pushMockActivity('export', 'Offline report exported', `${format.toUpperCase()} report written to ${path}.`, 'success');
      return mockSuccess({ canceled: false, path });
    },

    async openExternal(url) {
      await wait(120);
      if (!/^https:\/\//i.test(String(url || ''))) {
        return mockFailure('Blocked non-HTTPS URL.', compactText(url, 'No URL supplied'));
      }
      return mockSuccess();
    },

    async openCatalogSearch(query) {
      await wait(140);
      if (!query) {
        return mockFailure('No catalog query was supplied.');
      }
      pushMockActivity('update', 'Catalog search opened', `Query: ${query}`, 'info');
      return mockSuccess();
    },

    async revealPath(targetPath) {
      await wait(120);
      if (!targetPath) {
        return mockFailure('No downloaded file path was supplied.');
      }
      pushMockActivity('download', 'Download location revealed', compactText(targetPath, 'Downloaded package'), 'info');
      return mockSuccess();
    },

    async downloadOffer(offerId) {
      await wait(680);
      const offer = mockDb.updateResult.offers.find((candidate) => candidate.id === offerId);
      if (!offer) {
        return mockFailure('Offer not found.', compactText(offerId, 'No offer ID supplied'));
      }
      const result = {
        offerId,
        path: `C:\\Users\\Example\\Downloads\\DriverTrove\\${offer.id}.bin`,
        downloadedAt: nowIso(),
        verification: offer.hash ? 'hash metadata present' : 'hash unavailable; manual verification required'
      };
      pushMockActivity('update', 'Offer package downloaded', `${offer.title}: ${result.verification}.`, offer.confidence < 55 ? 'warning' : 'success');
      return mockSuccess({ result });
    },

    async getSettings() {
      await wait(120);
      return deepClone(mockDb.settings);
    },

    async setSettings(patch = {}) {
      await wait(170);
      mockDb.settings = { ...mockDb.settings, ...patch };
      pushMockActivity('settings', 'Settings updated', Object.keys(patch).map((key) => `${key}=${patch[key]}`).join(', '), 'info');
      return mockSuccess({ settings: deepClone(mockDb.settings) });
    },

    async getActivity() {
      await wait(180);
      return mockSuccess({ entries: deepClone(mockDb.activity) });
    },

    async getEnvironment() {
      await wait(100);
      return mockSuccess({
        isPackaged: false,
        platform: 'browser-mock',
        elevated: false,
        versions: {
          app: '0.1.0',
          electron: 'unavailable',
          chrome: 'browser',
          node: 'unavailable'
        }
      });
    }
  };

  function realBridge() {
    if (typeof window !== 'undefined' && window.driverTrove && typeof window.driverTrove === 'object') {
      return window.driverTrove;
    }
    return null;
  }

  async function invoke(method, args) {
    const bridge = realBridge();
    if (bridge && typeof bridge[method] === 'function') {
      try {
        const result = await Promise.resolve(bridge[method].call(bridge, args));
        if (result && typeof result === 'object') {
          return result;
        }
        return normalizeError(`${method} returned an invalid response.`, 'The bridge did not return a plain object.');
      } catch (error) {
        return normalizeError(`${method} failed.`, error && error.message ? error.message : String(error));
      }
    }

    if (typeof mockBridge[method] === 'function') {
      return mockBridge[method](args);
    }

    return normalizeError(`${method} is not available.`, 'Neither the Electron bridge nor the renderer mock provides this method.');
  }

  function cacheElements() {
    const ids = [
      'mainContent', 'pageTitle', 'connectionDot', 'connectionLabel', 'connectionDetail',
      'globalScanButton', 'refreshActivityButton', 'lastScanOutput', 'overviewStatusRegion',
      'overviewMetrics', 'topologyMount', 'topologyLegend', 'overviewWarnings', 'overviewActivity',
      'deviceStatusRegion', 'deviceSearch', 'deviceClassFilter', 'deviceStatusFilter',
      'clearDeviceFiltersButton', 'deviceResultsMeta', 'deviceTableBody', 'deviceTableWrap',
      'deviceDrawer', 'drawerBackdrop', 'drawerTitle', 'drawerContent', 'closeDrawerButton',
      'scanUpdatesButton', 'scanWindowsUpdatesButton', 'updateStatusRegion', 'updateSummary',
      'updateNotices', 'offersList', 'windowsUpdateResults', 'backupDirectoryPath',
      'chooseBackupDirButton', 'createBackupButton', 'createRestorePointButton', 'backupActionLog',
      'rollbackDeviceSelect', 'rollbackConfirmationInput', 'rollbackDriverButton',
      'chooseInfButton', 'infPathDisplay', 'stageOnlyInput', 'installConfirmationInput',
      'installInfButton', 'safeModeInstallNotice', 'reportReadiness', 'exportResults', 'activityFilter', 'reloadActivityButton',
      'activityStatusRegion', 'activityList', 'settingsStatusRegion', 'settingsList', 'environmentList', 'toastRegion', 'srStatus'
    ];

    ids.forEach((id) => {
      el[id] = document.getElementById(id);
    });
  }

  function announce(message) {
    if (el.srStatus) {
      el.srStatus.textContent = '';
      window.setTimeout(() => {
        el.srStatus.textContent = message;
      }, 20);
    }
  }

  function showToast(title, message, type = 'info') {
    if (!el.toastRegion) {
      return;
    }

    const toast = document.createElement('div');
    toast.className = `toast toast--${type}`;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    toast.innerHTML = `
      <div class="toast-body">
        <strong>${escapeHtml(title)}</strong>
        <span>${escapeHtml(message)}</span>
      </div>
      <button type="button" aria-label="Dismiss notification">✕</button>
    `;

    const dismiss = () => toast.remove();
    $('button', toast).addEventListener('click', dismiss);
    while (el.toastRegion.children.length >= 3) {
      el.toastRegion.firstElementChild.remove();
    }
    el.toastRegion.appendChild(toast);
    announce(`${title}. ${message}`);
    window.setTimeout(() => {
      if (toast.isConnected) {
        toast.remove();
      }
    }, type === 'error' ? 9000 : 6000);
  }

  function setButtonBusy(button, busy, busyText = 'Working…') {
    if (!button) {
      return;
    }
    if (busy) {
      if (!button.dataset.originalHtml) {
        button.dataset.originalHtml = button.innerHTML;
      }
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      button.textContent = busyText;
    } else {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      if (button.dataset.originalHtml) {
        button.innerHTML = button.dataset.originalHtml;
        delete button.dataset.originalHtml;
      }
    }
  }

  function stateBlock(kind, title, message, actionHtml = '') {
    return `
      <div class="state-block state-block--${escapeAttribute(kind)}">
        <div class="state-block-inner">
          <strong>${escapeHtml(title)}</strong>
          <p>${escapeHtml(message)}</p>
          ${actionHtml}
        </div>
      </div>
    `;
  }

  function loadingBlock(label = 'Loading local data') {
    return `
      <div class="state-block state-block--loading" aria-busy="true">
        <div class="state-block-inner">
          <strong>${escapeHtml(label)}</strong>
          <div class="loading-lines" aria-hidden="true">
            <div class="skeleton-line"></div>
            <div class="skeleton-line"></div>
            <div class="skeleton-line"></div>
          </div>
        </div>
      </div>
    `;
  }

  function noticeHtml(kind, title, message) {
    const icon = kind === 'warning' ? 'warning' : kind === 'danger' || kind === 'error' ? 'warning' : kind === 'success' ? 'check' : 'info';
    const normalized = kind === 'error' ? 'danger' : kind;
    return `
      <div class="notice notice-${escapeAttribute(normalized)}">
        ${iconUse(icon)}
        <div>
          <strong>${escapeHtml(title)}</strong>
          <p>${escapeHtml(message)}</p>
        </div>
      </div>
    `;
  }

  function metricCard({ label, value, detail, tone = '', meter = null }) {
    const meterHtml = meter === null ? '' : `<meter class="metric-meter" min="0" max="100" value="${asNumber(meter)}">${asNumber(meter)}%</meter>`;
    const longValue = String(value).length > 10;
    return `
      <article class="metric-card ${tone ? `metric-card--${escapeAttribute(tone)}` : ''} ${longValue ? 'metric-card--long' : ''}">
        <p class="metric-label">${escapeHtml(label)}</p>
        <span class="metric-value">${escapeHtml(value)}</span>
        <span class="metric-detail">${escapeHtml(detail)}</span>
        ${meterHtml}
      </article>
    `;
  }

  function setupNavigation() {
    const navItems = $$('.nav-item[data-page]');
    navItems.forEach((item, index) => {
      item.addEventListener('click', () => navigateTo(item.dataset.page, true));
      item.addEventListener('keydown', (event) => {
        const forward = event.key === 'ArrowDown' || event.key === 'ArrowRight';
        const backward = event.key === 'ArrowUp' || event.key === 'ArrowLeft';
        if (!forward && !backward) {
          return;
        }
        event.preventDefault();
        const direction = forward ? 1 : -1;
        const next = navItems[(index + direction + navItems.length) % navItems.length];
        next.focus();
      });
    });

    document.addEventListener('click', (event) => {
      const target = event.target.closest('[data-nav-target]');
      if (target) {
        navigateTo(target.dataset.navTarget, true);
      }
    });
  }

  function navigateTo(page, moveFocus = false) {
    const targetPage = document.getElementById(`page-${page}`);
    if (!targetPage) {
      return;
    }

    state.activePage = page;
    $$('.page').forEach((section) => {
      section.hidden = section.id !== `page-${page}`;
    });
    $$('.nav-item[data-page]').forEach((item) => {
      const active = item.dataset.page === page;
      item.classList.toggle('is-active', active);
      if (active) {
        item.setAttribute('aria-current', 'page');
      } else {
        item.removeAttribute('aria-current');
      }
    });

    el.pageTitle.textContent = targetPage.dataset.title || targetPage.querySelector('h2')?.textContent || 'DriverTrove';
    if (window.history && window.history.replaceState) {
      window.history.replaceState(null, '', `#${page}`);
    }
    if (moveFocus) {
      el.mainContent.focus({ preventScroll: true });
      el.mainContent.scrollTop = 0;
    }
  }

  function setupGlobalActions() {
    el.globalScanButton.addEventListener('click', () => scanSystem({ manual: true }));
    el.refreshActivityButton.addEventListener('click', () => loadActivity(true));

    document.addEventListener('click', (event) => {
      const action = event.target.closest('[data-action]');
      if (!action) {
        return;
      }
      if (action.dataset.action === 'scan-system') {
        scanSystem({ manual: true });
      }
      if (action.dataset.action === 'scan-updates') {
        navigateTo('updates', true);
        scanVendorUpdates();
      }
      if (action.dataset.action === 'choose-backup') {
        navigateTo('backup', true);
      }
    });
  }

  function updateConnectionCard() {
    const bridge = realBridge();
    if (!bridge) {
      state.bridgeMode = 'mock';
      el.connectionDot.className = 'status-dot status-dot--mock';
      el.connectionLabel.textContent = 'Mock data mode';
      el.connectionDetail.textContent = 'window.driverTrove is unavailable; browser-safe sample data is active';
      return;
    }

    const available = REQUIRED_METHODS.filter((method) => typeof bridge[method] === 'function');
    if (available.length === REQUIRED_METHODS.length) {
      state.bridgeMode = 'electron';
      el.connectionDot.className = 'status-dot status-dot--ok';
      el.connectionLabel.textContent = 'Electron bridge connected';
      el.connectionDetail.textContent = `${available.length} contract methods available`;
    } else {
      state.bridgeMode = 'partial';
      el.connectionDot.className = 'status-dot status-dot--error';
      el.connectionLabel.textContent = 'Partial bridge';
      el.connectionDetail.textContent = `${available.length}/${REQUIRED_METHODS.length} methods available; missing calls use mock fallback`;
    }
  }

  function normalizeScan(scan) {
    const normalized = scan && typeof scan === 'object' ? scan : {};
    normalized.host = normalized.host && typeof normalized.host === 'object' ? normalized.host : {};
    normalized.devices = asArray(normalized.devices);
    normalized.warnings = asArray(normalized.warnings).map(String);
    normalized.summary = normalized.summary && typeof normalized.summary === 'object' ? normalized.summary : {};
    normalized.summary.total = asNumber(normalized.summary.total, normalized.devices.length);
    normalized.summary.withDrivers = asNumber(normalized.summary.withDrivers, normalized.devices.filter((device) => !device.missingDriver).length);
    normalized.summary.problem = asNumber(normalized.summary.problem, normalized.devices.filter((device) => device.problemCode !== null && device.problemCode !== undefined).length);
    normalized.summary.unsigned = asNumber(normalized.summary.unsigned, normalized.devices.filter((device) => device.isSigned !== true).length);
    normalized.summary.classes = normalized.summary.classes && typeof normalized.summary.classes === 'object' ? normalized.summary.classes : {};
    normalized.summary.healthScore = Math.max(0, Math.min(100, asNumber(normalized.summary.healthScore, 0)));
    return normalized;
  }

  async function scanSystem(options = {}) {
    if (state.scanLoading) {
      return;
    }

    state.scanLoading = true;
    state.scanError = null;
    renderGlobalScanButton();
    renderScanDependentSections();

    const result = await invoke('scanSystem');
    state.scanLoading = false;

    if (!isFailure(result) && result.scan) {
      state.scan = normalizeScan(deepClone(result.scan));
      state.scanError = null;
      if (options.manual) {
        showToast('System scan complete', `${state.scan.summary.total} devices enumerated.`, 'success');
      }
      announce(`System scan complete. ${state.scan.summary.total} devices found.`);
    } else {
      state.scanError = failureText(result, 'System scan failed.');
      if (options.manual) {
        showToast('System scan failed', state.scanError, 'error');
      }
    }

    renderGlobalScanButton();
    renderScanDependentSections();
    if (!state.scanError) {
      loadActivity(false);
    }
  }

  function renderGlobalScanButton() {
    if (!el.globalScanButton) {
      return;
    }
    el.globalScanButton.disabled = state.scanLoading;
    el.globalScanButton.setAttribute('aria-busy', state.scanLoading ? 'true' : 'false');
    el.globalScanButton.innerHTML = `${iconUse('scan')}<span>${state.scanLoading ? 'Scanning…' : 'Scan system'}</span>`;
  }

  function renderScanDependentSections() {
    renderOverview();
    renderDeviceClassOptions();
    renderDevices();
    renderRollbackDeviceOptions();
    updateRollbackControls();
    renderReportReadiness();
  }

  function renderOverview() {
    const scan = state.scan;

    if (state.scanLoading) {
      el.overviewStatusRegion.innerHTML = '';
      el.overviewMetrics.innerHTML = Array.from({ length: 5 }, () => '<article class="metric-card"><div class="skeleton-block skeleton-block--metric"></div></article>').join('');
      el.topologyMount.innerHTML = loadingBlock('Enumerating hardware classes');
      el.topologyLegend.innerHTML = '';
      el.overviewWarnings.innerHTML = loadingBlock('Collecting scan warnings');
      el.lastScanOutput.textContent = 'Scan in progress';
      return;
    }

    if (state.scanError) {
      el.overviewStatusRegion.innerHTML = noticeHtml('error', 'Scan unavailable', state.scanError);
      el.overviewMetrics.innerHTML = '';
      el.topologyMount.innerHTML = stateBlock('error', 'Topology unavailable', 'Run a successful system scan to build the hardware class rail.', '<button class="button button-secondary" type="button" data-action="scan-system">Retry scan</button>');
      el.topologyLegend.innerHTML = '';
      el.overviewWarnings.innerHTML = stateBlock('error', 'Warnings unavailable', 'Scan warnings cannot be read until the scan succeeds.');
      el.lastScanOutput.textContent = 'Scan failed';
      return;
    }

    if (!scan) {
      el.overviewStatusRegion.innerHTML = '';
      el.overviewMetrics.innerHTML = '';
      el.topologyMount.innerHTML = stateBlock('empty', 'No system scan yet', 'Run a read-only scan to enumerate devices and build the class rail.', '<button class="button button-primary" type="button" data-action="scan-system">Scan system</button>');
      el.topologyLegend.innerHTML = '';
      el.overviewWarnings.innerHTML = stateBlock('empty', 'No warnings yet', 'Scan warnings and provenance notes will appear here after enumeration.');
      el.lastScanOutput.textContent = 'No scan has run yet';
      return;
    }

    el.overviewStatusRegion.innerHTML = '';
    el.lastScanOutput.textContent = `Scanned ${formatDateTime(scan.scannedAt)}`;

    const healthTone = scan.summary.healthScore >= 85 ? 'good' : scan.summary.healthScore >= 65 ? 'warning' : 'danger';
    el.overviewMetrics.innerHTML = [
      metricCard({
        label: 'Health score',
        value: `${scan.summary.healthScore}`,
        detail: scan.summary.problem ? 'Review required before servicing' : 'No blocking scan problems',
        tone: healthTone,
        meter: scan.summary.healthScore
      }),
      metricCard({
        label: 'Devices',
        value: String(scan.summary.total),
        detail: `${scan.summary.withDrivers} have installed drivers`,
        tone: ''
      }),
      metricCard({
        label: 'Problem devices',
        value: String(scan.summary.problem),
        detail: scan.summary.problem ? 'Inspect problem codes in Devices' : 'No problem codes reported',
        tone: scan.summary.problem ? 'danger' : 'good'
      }),
      metricCard({
        label: 'Unsigned / unknown',
        value: String(scan.summary.unsigned),
        detail: scan.summary.unsigned ? 'Verify signer before any action' : 'All inventoried drivers signed',
        tone: scan.summary.unsigned ? 'warning' : 'good'
      }),
      metricCard({
        label: 'Host',
        value: truncate(scan.host.machineName || scan.host.model, 13),
        detail: `${compactText(scan.host.manufacturer)} ${compactText(scan.host.model, '')}`.trim(),
        tone: ''
      })
    ].join('');

    renderTopology(scan);
    renderOverviewWarnings(scan);
    renderOverviewActivity();
  }

  function classHealth(scan, className) {
    const devices = scan.devices.filter((device) => (device.deviceClass || 'Unknown') === className);
    if (devices.some((device) => device.missingDriver || (device.problemCode !== null && device.problemCode !== undefined))) {
      return 'problem';
    }
    if (devices.some((device) => device.isSigned !== true)) {
      return 'review';
    }
    return 'ok';
  }

  function renderTopology(scan) {
    const entries = Object.entries(scan.summary.classes || {})
      .map(([className, count]) => [compactText(className, 'Unknown'), asNumber(count)])
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

    if (!entries.length) {
      el.topologyMount.innerHTML = stateBlock('empty', 'No classes reported', 'The scan did not include class counts.');
      el.topologyLegend.innerHTML = '';
      return;
    }

    const columns = Math.ceil(entries.length / 2);
    const width = Math.max(740, 310 + columns * 170);
    const hostX = 94;
    const railY = 126;
    const railEnd = width - 36;
    const travel = width > 1030 ? 'large' : width > 850 ? 'medium' : 'small';

    const nodes = entries.map(([className, count], index) => {
      const column = Math.floor(index / 2);
      const row = index % 2;
      return {
        className,
        count,
        x: 292 + column * 170,
        y: row === 0 ? 76 : 176,
        health: classHealth(scan, className)
      };
    });

    const links = nodes.map((node) => {
      const elbowX = node.x - 54;
      const path = `M ${hostX + 68} ${railY} H ${elbowX} V ${node.y} H ${node.x - 64}`;
      return `<path class="topology-link topology-link--${node.health}" d="${path}"/>`;
    }).join('');

    const nodeMarkup = nodes.map((node) => {
      const label = truncate(classLabel(node.className), 18);
      const healthText = node.health === 'problem' ? 'problem' : node.health === 'review' ? 'review' : 'ok';
      return `
        <g class="topology-node topology-node--${node.health}" tabindex="0" role="img" aria-label="${escapeAttribute(label)}: ${node.count} device${node.count === 1 ? '' : 's'}, ${healthText}">
          <rect x="${node.x - 62}" y="${node.y - 27}" width="124" height="54" rx="7"/>
          <text x="${node.x}" y="${node.y - 3}" text-anchor="middle" font-size="11" font-weight="700">${escapeHtml(truncate(node.className, 15))}</text>
          <text x="${node.x}" y="${node.y + 15}" text-anchor="middle" font-size="10" fill="#8f9ca2">${node.count} device${node.count === 1 ? '' : 's'}</text>
        </g>
      `;
    }).join('');

    const hostLabel = truncate(scan.host.machineName || scan.host.model || 'Local system', 16);
    const osLabel = `${compactText(scan.host.displayVersion, '')} ${compactText(scan.host.architecture, '')}`.trim() || 'Windows host';

    el.topologyMount.innerHTML = `
      <div class="topology-board">
        <svg class="topology-svg" data-travel="${travel}" viewBox="0 0 ${width} 250" role="img" aria-labelledby="topologySvgTitle topologySvgDesc">
          <title id="topologySvgTitle">Hardware class topology</title>
          <desc id="topologySvgDesc">A central scan rail connecting the local Windows host to detected hardware classes.</desc>
          <line class="topology-rail" x1="${hostX + 68}" y1="${railY}" x2="${railEnd}" y2="${railY}"/>
          <line class="topology-rail-pulse" x1="${hostX + 68}" y1="${railY}" x2="${railEnd}" y2="${railY}"/>
          ${links}
          <g class="topology-host">
            <rect x="${hostX - 68}" y="${railY - 42}" width="136" height="84" rx="8"/>
            <text x="${hostX}" y="${railY - 13}" text-anchor="middle" font-size="11" font-weight="700">${escapeHtml(hostLabel)}</text>
            <text x="${hostX}" y="${railY + 5}" text-anchor="middle" font-size="10">${escapeHtml(truncate(scan.host.model || 'Windows host', 20))}</text>
            <text x="${hostX}" y="${railY + 23}" text-anchor="middle" font-size="10">${escapeHtml(truncate(osLabel, 22))}</text>
          </g>
          ${nodeMarkup}
          <line class="topology-scanline" x1="${hostX + 68}" y1="${railY}" x2="${hostX + 70}" y2="${railY}"/>
        </svg>
      </div>
    `;

    el.topologyLegend.innerHTML = nodes.map((node) => `
      <li class="topology-chip topology-chip--${node.health}">
        <i aria-hidden="true"></i>
        <span>${escapeHtml(classLabel(node.className))}: ${node.count}</span>
      </li>
    `).join('');
  }

  function renderOverviewWarnings(scan) {
    if (!scan.warnings.length) {
      el.overviewWarnings.innerHTML = noticeHtml('success', 'No scan warnings', 'The read-only scan did not report provenance or inventory warnings.');
      return;
    }

    el.overviewWarnings.innerHTML = scan.warnings.map((warning) => noticeHtml('warning', 'Review before servicing', warning)).join('');
  }

  function humanizeActivityType(type) {
    const labels = {
      scan: 'System scan',
      update: 'Update event',
      updates: 'Update scan',
      download: 'Package download',
      catalog: 'Catalog search',
      backup: 'Driver backup',
      restore: 'Restore event',
      'restore-point': 'Restore point',
      install: 'Install event',
      inf: 'INF servicing',
      servicing: 'Driver servicing',
      'driver-stage': 'INF staged',
      'driver-install': 'INF install',
      'driver-rollback': 'Driver rollback',
      export: 'Report export',
      report: 'Report export',
      settings: 'Settings',
      error: 'Service error',
      activity: 'Activity'
    };
    if (labels[type]) {
      return labels[type];
    }
    return type.replace(/[-_]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
  }

  function normalizeActivityEntry(entry, index = 0) {
    const source = entry && typeof entry === 'object' ? entry : {};
    const type = compactText(source.type || source.category || source.kind, 'activity').toLowerCase();
    let message = compactText(source.message || source.description, '');
    if (!message && typeof source.detail === 'string') {
      message = source.detail;
    }
    if (!message && source.detail && typeof source.detail === 'object') {
      const keys = Object.keys(source.detail).slice(0, 4);
      message = keys.length ? `Details: ${keys.join(', ')}` : '';
    }
    const title = compactText(source.title || source.action || source.name, humanizeActivityType(type));
    const timestamp = source.timestamp || source.time || source.at || source.createdAt || '';
    const rawStatus = compactText(source.status || source.severity || source.level, 'info').toLowerCase();
    const status = ['success', 'warning', 'error', 'info'].includes(rawStatus) ? rawStatus : rawStatus === 'ok' ? 'success' : 'info';
    return {
      id: compactText(source.id, `activity-${index}`),
      type,
      title,
      message,
      timestamp,
      status
    };
  }

  function renderOverviewActivity() {
    if (state.activityLoading) {
      el.overviewActivity.innerHTML = loadingBlock('Loading recent activity');
      return;
    }
    if (!state.activity.length) {
      el.overviewActivity.innerHTML = stateBlock('empty', 'No activity yet', 'Scans, exports, backups, and update checks will appear here.');
      return;
    }
    el.overviewActivity.innerHTML = `<div class="activity-list">${state.activity.slice(0, 4).map(activityItemHtml).join('')}</div>`;
  }

  function deviceHealth(device) {
    if (device.missingDriver) {
      return { kind: 'problem', label: 'Missing driver' };
    }
    if (device.problemCode !== null && device.problemCode !== undefined) {
      return { kind: 'problem', label: `Problem ${device.problemCode}` };
    }
    if (device.isSigned !== true) {
      return { kind: 'warning', label: device.isSigned === false ? 'Unsigned' : 'Signer unknown' };
    }
    return { kind: 'ok', label: 'Healthy' };
  }

  function renderDeviceClassOptions() {
    const select = el.deviceClassFilter;
    if (!select) {
      return;
    }
    const current = state.deviceFilters.className;
    const classes = state.scan ? Array.from(new Set(state.scan.devices.map((device) => compactText(device.deviceClass, 'Unknown')))).sort((a, b) => a.localeCompare(b)) : [];
    select.innerHTML = '<option value="all">All classes</option>' + classes.map((className) => `<option value="${escapeAttribute(className)}">${escapeHtml(classLabel(className))}</option>`).join('');
    select.value = classes.includes(current) ? current : 'all';
    state.deviceFilters.className = select.value;
  }

  function deviceMatchesStatus(device, status) {
    const health = deviceHealth(device);
    if (status === 'problem') {
      return health.kind === 'problem' && !device.missingDriver;
    }
    if (status === 'missing') {
      return Boolean(device.missingDriver);
    }
    if (status === 'unsigned') {
      return device.isSigned !== true;
    }
    if (status === 'healthy') {
      return health.kind === 'ok';
    }
    return true;
  }

  function filteredDevices() {
    if (!state.scan) {
      return [];
    }
    const query = state.deviceFilters.query.trim().toLowerCase();
    return state.scan.devices.filter((device) => {
      if (state.deviceFilters.className !== 'all' && compactText(device.deviceClass, 'Unknown') !== state.deviceFilters.className) {
        return false;
      }
      if (!deviceMatchesStatus(device, state.deviceFilters.status)) {
        return false;
      }
      if (!query) {
        return true;
      }
      const haystack = [
        device.deviceName,
        device.manufacturer,
        device.provider,
        device.instanceId,
        device.infName,
        ...(device.hardwareIds || []),
        ...(device.compatibleIds || [])
      ].join(' ').toLowerCase();
      return haystack.includes(query);
    });
  }

  function renderDevices() {
    if (!el.deviceTableBody) {
      return;
    }

    if (state.scanLoading) {
      el.deviceStatusRegion.innerHTML = '';
      el.deviceResultsMeta.textContent = 'Scanning…';
      el.deviceTableBody.innerHTML = `
        <tr><td colspan="5"><div class="skeleton-block skeleton-block--table"></div></td></tr>
      `;
      return;
    }

    if (state.scanError) {
      el.deviceStatusRegion.innerHTML = noticeHtml('error', 'Device inventory unavailable', state.scanError);
      el.deviceResultsMeta.textContent = '0 devices';
      el.deviceTableBody.innerHTML = `<tr><td colspan="5">${stateBlock('error', 'Inventory unavailable', 'Run a successful system scan before filtering devices.', '<button class="button button-secondary" type="button" data-action="scan-system">Retry scan</button>')}</td></tr>`;
      return;
    }

    if (!state.scan) {
      el.deviceStatusRegion.innerHTML = '';
      el.deviceResultsMeta.textContent = 'No scan';
      el.deviceTableBody.innerHTML = `<tr><td colspan="5">${stateBlock('empty', 'No device inventory yet', 'Run a read-only scan to enumerate hardware.', '<button class="button button-primary" type="button" data-action="scan-system">Scan system</button>')}</td></tr>`;
      return;
    }

    el.deviceStatusRegion.innerHTML = '';
    const devices = filteredDevices();
    const total = state.scan.devices.length;
    el.deviceResultsMeta.textContent = `${devices.length} of ${total} device${total === 1 ? '' : 's'}`;

    if (!devices.length) {
      el.deviceTableBody.innerHTML = `<tr><td colspan="5">${stateBlock('empty', 'No devices match the filters', 'Adjust the search text or clear class and status filters.', '<button class="button button-secondary" type="button" data-action="clear-device-filters">Clear filters</button>')}</td></tr>`;
      return;
    }

    el.deviceTableBody.innerHTML = devices.map((device) => {
      const health = deviceHealth(device);
      const key = compactText(device.key || device.instanceId, device.deviceName);
      const provider = compactText(device.provider || device.manufacturer, 'No provider');
      const version = compactText(device.driverVersion, device.missingDriver ? 'No driver installed' : 'Version unknown');
      return `
        <tr tabindex="0" data-device-key="${escapeAttribute(key)}" aria-label="Inspect ${escapeAttribute(compactText(device.deviceName, 'device'))}">
          <td>
            <div class="device-name">
              <strong>${escapeHtml(compactText(device.deviceName, 'Unknown device'))}</strong>
              <span>${escapeHtml(truncate(device.instanceId, 72))}</span>
            </div>
          </td>
          <td>
            <div class="class-cell">
              <strong>${escapeHtml(classLabel(device.deviceClass))}</strong>
              <span>${escapeHtml(compactText(device.deviceClass, 'Unknown'))}</span>
            </div>
          </td>
          <td>
            <div class="driver-cell">
              <strong>${escapeHtml(version)}</strong>
              <span>${escapeHtml(provider)}</span>
            </div>
          </td>
          <td><span class="status-pill status-pill--${health.kind}">${escapeHtml(health.label)}</span></td>
          <td><button class="button button-ghost row-action" type="button" data-inspect-device="${escapeAttribute(key)}">Inspect</button></td>
        </tr>
      `;
    }).join('');
  }

  function setupDeviceControls() {
    el.deviceSearch.addEventListener('input', () => {
      state.deviceFilters.query = el.deviceSearch.value;
      renderDevices();
    });

    el.deviceClassFilter.addEventListener('change', () => {
      state.deviceFilters.className = el.deviceClassFilter.value;
      renderDevices();
    });

    el.deviceStatusFilter.addEventListener('change', () => {
      state.deviceFilters.status = el.deviceStatusFilter.value;
      renderDevices();
    });

    el.clearDeviceFiltersButton.addEventListener('click', clearDeviceFilters);

    document.addEventListener('click', (event) => {
      if (event.target.closest('[data-action="clear-device-filters"]')) {
        clearDeviceFilters();
        return;
      }

      const inspectButton = event.target.closest('[data-inspect-device]');
      if (inspectButton) {
        openDeviceDrawer(inspectButton.dataset.inspectDevice);
        return;
      }

      const row = event.target.closest('tr[data-device-key]');
      if (row && !event.target.closest('button')) {
        openDeviceDrawer(row.dataset.deviceKey);
      }
    });

    el.deviceTableBody.addEventListener('keydown', (event) => {
      if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('tr[data-device-key]')) {
        event.preventDefault();
        openDeviceDrawer(event.target.dataset.deviceKey);
      }
    });
  }

  function clearDeviceFilters() {
    state.deviceFilters.query = '';
    state.deviceFilters.className = 'all';
    state.deviceFilters.status = 'all';
    el.deviceSearch.value = '';
    el.deviceClassFilter.value = 'all';
    el.deviceStatusFilter.value = 'all';
    renderDevices();
    el.deviceSearch.focus();
  }

  function findDevice(key) {
    if (!state.scan) {
      return null;
    }
    return state.scan.devices.find((device) => compactText(device.key || device.instanceId, device.deviceName) === key) || null;
  }

  function openDeviceDrawer(key) {
    const device = findDevice(key);
    if (!device) {
      showToast('Device not found', 'The selected device is not present in the current scan.', 'warning');
      return;
    }
    state.selectedDeviceKey = key;
    state.lastDrawerFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    renderDeviceDetail(device);
    el.drawerBackdrop.hidden = false;
    el.deviceDrawer.hidden = false;
    document.body.classList.add('drawer-open');
    window.setTimeout(() => el.closeDrawerButton.focus(), 0);
  }

  function closeDeviceDrawer() {
    if (el.deviceDrawer.hidden) {
      return;
    }
    state.selectedDeviceKey = null;
    el.drawerBackdrop.hidden = true;
    el.deviceDrawer.hidden = true;
    document.body.classList.remove('drawer-open');
    if (state.lastDrawerFocus && state.lastDrawerFocus.isConnected) {
      state.lastDrawerFocus.focus();
    }
  }

  function setupDrawer() {
    el.closeDrawerButton.addEventListener('click', closeDeviceDrawer);
    el.drawerBackdrop.addEventListener('click', closeDeviceDrawer);

    document.addEventListener('keydown', (event) => {
      if (el.deviceDrawer.hidden) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        closeDeviceDrawer();
        return;
      }
      if (event.key !== 'Tab') {
        return;
      }
      const focusable = $$('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])', el.deviceDrawer)
        .filter((node) => !node.disabled && node.offsetParent !== null);
      if (!focusable.length) {
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });

    el.drawerContent.addEventListener('click', async (event) => {
      const action = event.target.closest('[data-drawer-action]');
      if (!action) {
        return;
      }
      const device = findDevice(state.selectedDeviceKey);
      if (!device) {
        return;
      }
      if (action.dataset.drawerAction === 'catalog') {
        const query = [device.deviceName, ...(device.hardwareIds || []).slice(0, 1)].filter(Boolean).join(' ');
        await openCatalogSearch(query);
      }
      if (action.dataset.drawerAction === 'updates') {
        closeDeviceDrawer();
        navigateTo('updates', true);
        scanVendorUpdates();
      }
      if (action.dataset.drawerAction === 'rollback') {
        closeDeviceDrawer();
        navigateTo('backup', true);
        state.rollback.deviceKey = compactText(device.key || device.instanceId, '');
        renderRollbackDeviceOptions();
        updateRollbackControls();
        window.setTimeout(() => el.rollbackConfirmationInput.focus(), 80);
      }
    });
  }

  function detailRow(label, value, mono = false) {
    return `<dt>${escapeHtml(label)}</dt><dd>${mono ? `<code>${escapeHtml(value)}</code>` : escapeHtml(value)}</dd>`;
  }

  function idList(title, values) {
    const list = asArray(values);
    if (!list.length) {
      return `
        <section class="detail-section">
          <h3>${escapeHtml(title)}</h3>
          <p class="text-muted">No identifiers were reported.</p>
        </section>
      `;
    }
    return `
      <section class="detail-section">
        <h3>${escapeHtml(title)}</h3>
        <ul class="id-list">
          ${list.map((id) => `<li><code>${escapeHtml(id)}</code></li>`).join('')}
        </ul>
      </section>
    `;
  }

  function renderDeviceDetail(device) {
    const health = deviceHealth(device);
    el.drawerTitle.textContent = compactText(device.deviceName, 'Unknown device');

    const driverRows = [
      detailRow('Provider', compactText(device.provider, 'Unknown provider')),
      detailRow('Version', compactText(device.driverVersion, device.missingDriver ? 'No driver installed' : 'Unknown version'), true),
      detailRow('Driver date', device.driverDate ? formatDate(device.driverDate) : 'Unknown date'),
      detailRow('INF', compactText(device.infName, 'Not reported'), true),
      detailRow('Signer', compactText(device.signer, 'Not reported')),
      detailRow('Signed', device.isSigned === true ? 'Yes' : device.isSigned === false ? 'No' : 'Unknown')
    ].join('');

    const statusRows = [
      detailRow('Status', compactText(device.status, 'Unknown')),
      detailRow('Problem code', device.problemCode === null || device.problemCode === undefined ? 'None' : String(device.problemCode), true),
      detailRow('Problem label', compactText(device.problemLabel, 'Not reported')),
      detailRow('Missing driver', device.missingDriver ? 'Yes' : 'No'),
      detailRow('Manufacturer', compactText(device.manufacturer, 'Unknown manufacturer')),
      detailRow('Class', classLabel(device.deviceClass))
    ].join('');

    el.drawerContent.innerHTML = `
      <div class="notice ${health.kind === 'ok' ? 'notice-success' : health.kind === 'warning' ? 'notice-warning' : 'notice-danger'}">
        ${iconUse(health.kind === 'ok' ? 'check' : 'warning')}
        <div>
          <strong>${escapeHtml(health.label)}</strong>
          <p>${health.kind === 'ok' ? 'No blocking problem was reported by the last scan.' : 'Verify identifiers and provenance before taking action on this device.'}</p>
        </div>
      </div>

      <section class="detail-section">
        <h3>Identity</h3>
        <dl class="detail-grid">
          ${detailRow('Instance ID', compactText(device.instanceId, 'Not reported'), true)}
          ${detailRow('Device key', compactText(device.key, 'Not reported'), true)}
        </dl>
      </section>

      <section class="detail-section">
        <h3>Status</h3>
        <dl class="detail-grid">${statusRows}</dl>
      </section>

      <section class="detail-section">
        <h3>Driver provenance</h3>
        <dl class="detail-grid">${driverRows}</dl>
      </section>

      ${idList('Hardware IDs', device.hardwareIds)}
      ${idList('Compatible IDs', device.compatibleIds)}

      <section class="detail-section">
        <h3>Next safe actions</h3>
        <p class="text-muted">Catalog lookup is read-only. Update scans provide evidence; they do not install drivers.</p>
        <div class="inline-actions">
          <button class="button button-secondary" type="button" data-drawer-action="catalog">Search catalog</button>
          <button class="button button-secondary" type="button" data-drawer-action="updates">Scan vendor updates</button>
          <button class="button button-secondary" type="button" data-drawer-action="rollback" ${device.missingDriver ? 'disabled' : ''}>Prepare rollback</button>
        </div>
      </section>
    `;
  }

  function setupUpdateActions() {
    el.scanUpdatesButton.addEventListener('click', scanVendorUpdates);
    el.scanWindowsUpdatesButton.addEventListener('click', scanWindowsUpdates);

    el.offersList.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-offer-action]');
      if (!button || button.disabled) {
        return;
      }
      const offer = state.updateResult && asArray(state.updateResult.offers).find((candidate) => candidate.id === button.dataset.offerId);
      if (!offer) {
        showToast('Offer unavailable', 'The selected offer is not in the current result set.', 'warning');
        return;
      }

      if (button.dataset.offerAction === 'details') {
        await openExternal(offer.detailsUrl);
      }
      if (button.dataset.offerAction === 'catalog') {
        const query = `${offer.deviceName || ''} ${offer.displayVersion || offer.version || ''}`.trim();
        await openCatalogSearch(query);
      }
      if (button.dataset.offerAction === 'download') {
        await downloadOffer(offer);
      }
      if (button.dataset.offerAction === 'reveal') {
        await revealDownloadedOffer(offer);
      }
    });
  }

  function normalizeUpdateResult(result) {
    const normalized = result && typeof result === 'object' ? result : {};
    normalized.offers = asArray(normalized.offers).map((offer, index) => ({
      id: compactText(offer && offer.id, `offer-${index}`),
      deviceKey: offer && offer.deviceKey ? String(offer.deviceKey) : null,
      deviceName: compactText(offer && offer.deviceName, 'Unknown device'),
      provider: compactText(offer && offer.provider, 'Unknown provider'),
      sourceKind: compactText(offer && offer.sourceKind, 'unknown-source'),
      title: compactText(offer && offer.title, 'Untitled driver offer'),
      version: compactText(offer && offer.version, 'Unknown'),
      displayVersion: compactText(offer && offer.displayVersion, offer && offer.version ? String(offer.version) : 'Unknown'),
      releaseDate: offer && offer.releaseDate ? offer.releaseDate : null,
      detailsUrl: offer && offer.detailsUrl ? String(offer.detailsUrl) : null,
      downloadUrl: offer && offer.downloadUrl ? String(offer.downloadUrl) : null,
      hash: offer && offer.hash ? String(offer.hash) : null,
      size: offer && offer.size ? String(offer.size) : null,
      channel: compactText(offer && offer.channel, 'Unspecified channel'),
      confidence: Math.max(0, Math.min(100, asNumber(offer && offer.confidence, 0))),
      applicabilityScore: Math.max(0, Math.min(100, asNumber(offer && offer.applicabilityScore, 0))),
      whql: offer && typeof offer.whql === 'boolean' ? offer.whql : null,
      comparison: ['update-available', 'up-to-date', 'older-than-installed', 'unknown'].includes(offer && offer.comparison) ? offer.comparison : 'unknown',
      installedVersion: offer && offer.installedVersion ? String(offer.installedVersion) : null,
      reasons: asArray(offer && offer.reasons).map(String),
      warnings: asArray(offer && offer.warnings).map(String)
    }));
    normalized.notices = asArray(normalized.notices).map(String);
    normalized.errors = asArray(normalized.errors);
    normalized.summary = normalized.summary && typeof normalized.summary === 'object' ? normalized.summary : {};
    normalized.summary.total = asNumber(normalized.summary.total, normalized.offers.length);
    normalized.summary.updatesAvailable = asNumber(normalized.summary.updatesAvailable, normalized.offers.filter((offer) => offer.comparison === 'update-available').length);
    normalized.summary.upToDate = asNumber(normalized.summary.upToDate, normalized.offers.filter((offer) => offer.comparison === 'up-to-date').length);
    normalized.summary.reviewRequired = asNumber(normalized.summary.reviewRequired, normalized.offers.filter((offer) => offer.confidence < 70 || offer.comparison === 'unknown').length);
    normalized.summary.highConfidence = asNumber(normalized.summary.highConfidence, normalized.offers.filter((offer) => offer.confidence >= 80).length);
    return normalized;
  }

  async function scanVendorUpdates() {
    if (state.updatesLoading) {
      return;
    }
    state.updatesLoading = true;
    state.updatesError = null;
    renderUpdates();

    const result = await invoke('scanUpdates', { includeWindowsUpdate: false });
    state.updatesLoading = false;

    if (!isFailure(result) && result.result) {
      state.updateResult = normalizeUpdateResult(deepClone(result.result));
      state.updatesError = null;
      showToast('Vendor scan complete', `${state.updateResult.summary.total} offers evaluated.`, 'success');
    } else {
      state.updatesError = failureText(result, 'Vendor update scan failed.');
      showToast('Vendor scan failed', state.updatesError, 'error');
    }

    renderUpdates();
    renderReportReadiness();
  }

  async function scanWindowsUpdates() {
    if (state.windowsLoading) {
      return;
    }
    state.windowsLoading = true;
    state.windowsError = null;
    renderWindowsUpdates();

    const result = await invoke('scanWindowsUpdates');
    state.windowsLoading = false;

    if (!isFailure(result) && result.result) {
      state.windowsResult = deepClone(result.result);
      state.windowsError = null;
      if (state.windowsResult.success === false) {
        showToast('Windows Update returned an error', compactText(state.windowsResult.error, 'The scan result was unsuccessful.'), 'warning');
      } else {
        const count = asArray(state.windowsResult.updates).length;
        showToast('Windows Update scan complete', `${count} driver update${count === 1 ? '' : 's'} reported.`, 'success');
      }
    } else {
      state.windowsError = failureText(result, 'Windows Update scan failed.');
      showToast('Windows Update scan failed', state.windowsError, 'error');
    }

    renderWindowsUpdates();
    renderReportReadiness();
  }

  function renderUpdates() {
    renderUpdateButtons();
    renderUpdateSummary();
    renderUpdateNotices();
    renderOffers();
  }

  function renderUpdateButtons() {
    el.scanUpdatesButton.disabled = state.updatesLoading;
    el.scanUpdatesButton.setAttribute('aria-busy', state.updatesLoading ? 'true' : 'false');
    el.scanUpdatesButton.innerHTML = `${iconUse('scan')}<span>${state.updatesLoading ? 'Scanning vendors…' : 'Scan vendor updates'}</span>`;

    el.scanWindowsUpdatesButton.disabled = state.windowsLoading;
    el.scanWindowsUpdatesButton.setAttribute('aria-busy', state.windowsLoading ? 'true' : 'false');
    el.scanWindowsUpdatesButton.innerHTML = `${iconUse('scan')}<span>${state.windowsLoading ? 'Scanning Windows…' : 'Scan Windows Update'}</span>`;
  }

  function renderUpdateSummary() {
    if (state.updatesLoading) {
      el.updateStatusRegion.innerHTML = '';
      el.updateSummary.innerHTML = Array.from({ length: 5 }, () => '<article class="metric-card"><div class="skeleton-block skeleton-block--compact"></div></article>').join('');
      return;
    }

    if (state.updatesError) {
      el.updateStatusRegion.innerHTML = noticeHtml('error', 'Vendor scan failed', state.updatesError);
      el.updateSummary.innerHTML = '';
      return;
    }

    el.updateStatusRegion.innerHTML = '';
    if (!state.updateResult) {
      el.updateSummary.innerHTML = '';
      return;
    }

    const summary = state.updateResult.summary;
    el.updateSummary.innerHTML = [
      metricCard({ label: 'Offers evaluated', value: String(summary.total), detail: 'Catalog candidates, not instructions', tone: '' }),
      metricCard({ label: 'Updates available', value: String(summary.updatesAvailable), detail: 'Comparable newer versions', tone: summary.updatesAvailable ? 'warning' : 'good' }),
      metricCard({ label: 'Up to date', value: String(summary.upToDate), detail: 'Comparable versions matched', tone: 'good' }),
      metricCard({ label: 'Review required', value: String(summary.reviewRequired), detail: 'Low evidence or unknown comparison', tone: summary.reviewRequired ? 'warning' : 'good' }),
      metricCard({ label: 'High confidence', value: String(summary.highConfidence), detail: 'Strong IDs and platform evidence', tone: 'good' })
    ].join('');
  }

  function renderUpdateNotices() {
    if (!state.updateResult) {
      el.updateNotices.innerHTML = '';
      return;
    }

    const notices = state.updateResult.notices.map((notice) => noticeHtml('info', 'Catalog notice', notice));
    const errors = state.updateResult.errors.map((providerError) => {
      const provider = compactText(providerError && (providerError.provider || providerError.name), 'Provider');
      const message = compactText(providerError && (providerError.message || providerError.error), 'Provider returned an unknown error.');
      return noticeHtml('warning', `${provider} warning`, message);
    });
    el.updateNotices.innerHTML = [...notices, ...errors].join('');
  }

  function confidenceBand(confidence) {
    if (confidence >= 80) {
      return { key: 'high', label: 'High confidence', copy: 'Strong identifier and platform evidence. Still verify warnings before action.' };
    }
    if (confidence >= 55) {
      return { key: 'medium', label: 'Review recommended', copy: 'Some evidence matches, but at least one applicability factor is weak or missing.' };
    }
    return { key: 'low', label: 'Low confidence', copy: 'Insufficient proof of applicability. Do not treat this package as correct for the device.' };
  }

  function comparisonLabel(comparison) {
    return {
      'update-available': 'Update available',
      'up-to-date': 'Up to date',
      'older-than-installed': 'Older than installed',
      unknown: 'Comparison unknown'
    }[comparison] || 'Comparison unknown';
  }

  function renderOffers() {
    if (state.updatesLoading) {
      el.offersList.innerHTML = loadingBlock('Evaluating vendor catalogs');
      return;
    }

    if (state.updatesError) {
      el.offersList.innerHTML = stateBlock('error', 'Offers unavailable', 'The vendor scan failed, so no catalog evidence can be shown.', '<button class="button button-secondary" type="button" data-action="scan-updates">Retry scan</button>');
      return;
    }

    if (!state.updateResult) {
      el.offersList.innerHTML = stateBlock('empty', 'No vendor scan yet', 'Scan vendor catalogs to compare evidence with installed drivers.', '<button class="button button-primary" type="button" data-action="scan-updates">Scan vendor updates</button>');
      return;
    }

    if (!state.updateResult.offers.length) {
      el.offersList.innerHTML = stateBlock('empty', 'No offers found', 'Supported catalogs returned no candidate packages for this scan.');
      return;
    }

    el.offersList.innerHTML = state.updateResult.offers.map(renderOfferCard).join('');
  }

  function renderOfferCard(offer) {
    const band = confidenceBand(offer.confidence);
    const busy = state.offerBusy.has(offer.id);
    const genericEvidence = /generic|universal|aggregat|collection/i.test(`${offer.sourceKind} ${offer.title} ${offer.provider}`);
    const needsApplicabilityCallout = genericEvidence || offer.confidence < 55 || offer.comparison === 'unknown';
    const whqlText = offer.whql === true ? 'WHQL signed' : offer.whql === false ? 'Not WHQL' : 'WHQL unknown';
    const release = offer.releaseDate ? formatDate(offer.releaseDate) : 'No release date';
    const reasonList = asArray(offer.reasons);
    const reasons = reasonList.length ? reasonList : ['No applicability reasons were supplied by the provider.'];
    const warnings = asArray(offer.warnings);

    return `
      <article class="offer-card offer-card--${band.key}">
        <div class="offer-main">
          <div>
            <div class="offer-title-row">
              <div>
                <h4>${escapeHtml(offer.title)}</h4>
                <p class="offer-device">For ${escapeHtml(offer.deviceName)}</p>
              </div>
              <span class="status-pill status-pill--${offer.comparison === 'up-to-date' ? 'ok' : offer.comparison === 'update-available' ? 'warning' : 'problem'}">${escapeHtml(comparisonLabel(offer.comparison))}</span>
            </div>
            <div class="offer-metadata" aria-label="Offer metadata">
              <span class="meta-chip">Version <strong>${escapeHtml(offer.displayVersion)}</strong></span>
              <span class="meta-chip">Installed <strong>${escapeHtml(offer.installedVersion || 'none / unknown')}</strong></span>
              <span class="meta-chip">${escapeHtml(release)}</span>
              <span class="meta-chip">${escapeHtml(whqlText)}</span>
              <span class="meta-chip">${escapeHtml(offer.channel)}</span>
              <span class="meta-chip">${escapeHtml(offer.size || 'Size unknown')}</span>
              <span class="meta-chip">${offer.hash ? 'Hash reported' : 'Hash unavailable'}</span>
              <span class="meta-chip">${escapeHtml(offer.provider)}</span>
            </div>
          </div>

          <div class="confidence-box">
            <header>
              <strong>${escapeHtml(band.label)}</strong>
              <span class="confidence-value">${offer.confidence}%</span>
            </header>
            <meter class="confidence-meter" min="0" max="100" low="55" high="80" optimum="100" value="${offer.confidence}" aria-label="Confidence ${offer.confidence} percent">${offer.confidence}%</meter>
            <p class="confidence-copy">${escapeHtml(band.copy)} Applicability score: ${offer.applicabilityScore}%.</p>
          </div>
        </div>

        ${needsApplicabilityCallout ? `<div class="applicability-callout"><strong>Applicability is not proven.</strong> ${genericEvidence ? 'This appears broad or generic.' : 'Evidence is incomplete.'} Verify exact hardware IDs, subsystem IDs, operating system target, and publisher before using it.</div>` : ''}

        <div class="evidence-grid">
          <section class="evidence-box">
            <h5>Reasons for match</h5>
            <ul>${reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('')}</ul>
          </section>
          <section class="evidence-box ${warnings.length ? 'evidence-box--warnings' : ''}">
            <h5>Warnings</h5>
            ${warnings.length ? `<ul>${warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join('')}</ul>` : '<p class="text-muted">No provider warnings were reported.</p>'}
          </section>
        </div>

        <div class="offer-actions">
          <button class="button button-secondary" type="button" data-offer-action="details" data-offer-id="${escapeAttribute(offer.id)}" ${offer.detailsUrl ? '' : 'disabled'}>
            ${iconUse('external')}<span>Open details</span>
          </button>
          <button class="button button-secondary" type="button" data-offer-action="catalog" data-offer-id="${escapeAttribute(offer.id)}">
            ${iconUse('search')}<span>Search catalog</span>
          </button>
          <button class="button ${offer.confidence < 55 ? 'button-danger' : 'button-primary'}" type="button" data-offer-action="download" data-offer-id="${escapeAttribute(offer.id)}" ${busy || !offer.downloadUrl ? 'disabled' : ''} ${offer.downloadUrl ? '' : 'title="No direct vendor download metadata is available"'}>
            ${iconUse('download')}<span>${busy ? 'Downloading…' : !offer.downloadUrl ? 'No direct download' : offer.confidence < 55 ? 'Download after review' : 'Download package'}</span>
          </button>
          ${state.downloadedOffers.has(offer.id) ? `<button class="button button-secondary" type="button" data-offer-action="reveal" data-offer-id="${escapeAttribute(offer.id)}">${iconUse('folder')}<span>Show in folder</span></button>` : ''}
        </div>
      </article>
    `;
  }

  async function openExternal(url) {
    if (!url) {
      showToast('No external link', 'This result does not include a details URL.', 'warning');
      return;
    }
    if (!/^https:\/\//i.test(url)) {
      showToast('External link blocked', 'Only HTTPS links are allowed.', 'error');
      return;
    }
    const result = await invoke('openExternal', url);
    if (isFailure(result)) {
      showToast('Could not open link', failureText(result), 'error');
    } else {
      showToast('External link opened', 'The HTTPS page was handed to the system browser.', 'success');
    }
  }

  async function openCatalogSearch(query) {
    const result = await invoke('openCatalogSearch', query);
    if (isFailure(result)) {
      showToast('Catalog search failed', failureText(result), 'error');
    } else {
      showToast('Catalog search opened', query, 'success');
    }
  }

  async function downloadOffer(offer) {
    if (state.offerBusy.has(offer.id)) {
      return;
    }
    state.offerBusy.add(offer.id);
    renderOffers();

    const result = await invoke('downloadOffer', offer.id);
    state.offerBusy.delete(offer.id);

    if (isFailure(result)) {
      showToast('Download failed', failureText(result), 'error');
    } else {
      const download = result.result || {};
      if (download.path) {
        state.downloadedOffers.set(offer.id, download.path);
      }
      const verification = compactText(download.message || download.verification, 'The file was not executed.');
      showToast('Download complete', `${compactText(download.path, 'Package downloaded')}. ${verification}`, offer.confidence < 55 ? 'warning' : 'success');
    }

    renderOffers();
    loadActivity(false);
  }

  async function revealDownloadedOffer(offer) {
    const targetPath = state.downloadedOffers.get(offer.id);
    if (!targetPath) {
      showToast('Download not recorded', 'Download the package in this session before revealing it.', 'warning');
      return;
    }
    const result = await invoke('revealPath', targetPath);
    if (isFailure(result)) {
      showToast('Could not reveal download', failureText(result), 'error');
    } else {
      showToast('Download folder opened', 'The package was revealed in File Explorer and was not executed.', 'info');
    }
  }

  function normalizeWindowsUpdate(update, index) {
    const source = update && typeof update === 'object' ? update : {};
    return {
      id: compactText(source.updateId || source.id || source.identity, `windows-update-${index}`),
      title: compactText(source.title || source.name || source.description, 'Windows driver update'),
      deviceName: compactText(source.deviceName || source.device || source.model, ''),
      provider: compactText(source.provider || source.manufacturer, 'Windows Update'),
      version: compactText(source.version || source.driverVersion, 'Version unknown'),
      releaseDate: source.releaseDate || source.driverDate || source.date || source.publishedAt || null,
      size: source.size || source.sizeBytes || source.downloadSize || source.maxDownloadSize || null,
      rebootRequired: Boolean(source.rebootRequired),
      isBeta: Boolean(source.isBeta),
      isMandatory: Boolean(source.isMandatory)
    };
  }

  function renderWindowsUpdates() {
    el.scanWindowsUpdatesButton.disabled = state.windowsLoading;
    el.scanWindowsUpdatesButton.setAttribute('aria-busy', state.windowsLoading ? 'true' : 'false');
    el.scanWindowsUpdatesButton.innerHTML = `${iconUse('scan')}<span>${state.windowsLoading ? 'Scanning Windows…' : 'Scan Windows Update'}</span>`;

    if (state.windowsLoading) {
      el.windowsUpdateResults.innerHTML = loadingBlock('Checking Windows Update');
      return;
    }

    if (state.windowsError) {
      el.windowsUpdateResults.innerHTML = stateBlock('error', 'Windows Update scan failed', state.windowsError);
      return;
    }

    if (!state.windowsResult) {
      el.windowsUpdateResults.innerHTML = stateBlock('empty', 'Windows Update not checked', 'Run the separate Windows Update scan when you want Microsoft-channel results.');
      return;
    }

    if (state.windowsResult.success === false) {
      el.windowsUpdateResults.innerHTML = noticeHtml('error', 'Windows Update returned an error', compactText(state.windowsResult.error, 'The scan did not complete successfully.'));
      return;
    }

    const updates = asArray(state.windowsResult.updates).map(normalizeWindowsUpdate);
    if (!updates.length) {
      el.windowsUpdateResults.innerHTML = stateBlock('empty', 'No Windows driver updates', `Windows Update reported no driver updates. Last checked ${formatDateTime(state.windowsResult.scannedAt)}.`);
      return;
    }

    el.windowsUpdateResults.innerHTML = `
      <p class="text-muted">Last checked ${escapeHtml(formatDateTime(state.windowsResult.scannedAt))}. These results are not vendor-catalog evidence.</p>
      <div class="windows-list">
        ${updates.map((update) => `
          <article class="windows-update-item">
            <div>
              <strong>${escapeHtml(update.title)}</strong>
              <p>${escapeHtml(update.deviceName || 'Device association not reported')} · ${escapeHtml(update.provider)}</p>
              ${update.rebootRequired || update.isBeta || update.isMandatory ? `<p class="text-subtle">${[update.isMandatory ? 'Mandatory' : '', update.isBeta ? 'Beta channel' : '', update.rebootRequired ? 'Reboot may be required' : ''].filter(Boolean).join(' · ')}</p>` : ''}
            </div>
            <div class="windows-update-meta">
              <span>${escapeHtml(update.version)}</span><br>
              <span>${escapeHtml(update.releaseDate ? formatDate(update.releaseDate) : 'Date unknown')}</span><br>
              <span>${escapeHtml(update.size ? formatBytes(update.size) : 'Size unknown')}</span>
            </div>
          </article>
        `).join('')}
      </div>
    `;
  }

  function setupBackupActions() {
    el.chooseBackupDirButton.addEventListener('click', chooseBackupDirectory);
    el.createBackupButton.addEventListener('click', createBackup);
    el.createRestorePointButton.addEventListener('click', createRestorePoint);
    el.rollbackDeviceSelect.addEventListener('change', () => {
      state.rollback.deviceKey = el.rollbackDeviceSelect.value;
      updateRollbackControls();
    });
    el.rollbackConfirmationInput.addEventListener('input', () => {
      state.rollback.confirmation = el.rollbackConfirmationInput.value;
      updateRollbackControls();
    });
    el.rollbackDriverButton.addEventListener('click', rollbackDriver);
    el.chooseInfButton.addEventListener('click', chooseInf);
    el.stageOnlyInput.addEventListener('change', () => {
      state.install.stageOnly = el.stageOnlyInput.checked;
      updateInstallControls();
    });
    el.installConfirmationInput.addEventListener('input', () => {
      state.install.confirmation = el.installConfirmationInput.value;
      updateInstallControls();
    });
    el.installInfButton.addEventListener('click', installInf);
    renderBackupLog();
    renderRollbackDeviceOptions();
    updateRollbackControls();
    updateInstallControls();
  }

  function addBackupLog(title, message, tone = 'success', path = '') {
    state.backupLog.unshift({
      title,
      message,
      tone,
      path,
      timestamp: nowIso()
    });
    state.backupLog = state.backupLog.slice(0, 12);
    renderBackupLog();
  }

  function renderBackupLog() {
    if (!state.backupLog.length) {
      el.backupActionLog.innerHTML = stateBlock('empty', 'No servicing actions yet', 'Backup, restore point, and INF servicing results will be recorded here.');
      return;
    }

    el.backupActionLog.innerHTML = `
      <ul class="log-list">
        ${state.backupLog.map((entry) => `
          <li class="log-item log-item--${escapeAttribute(entry.tone)}">
            <div>
              <strong>${escapeHtml(entry.title)}</strong>
              <span>${escapeHtml(entry.message)}</span>
              ${entry.path ? `<code>${escapeHtml(entry.path)}</code>` : ''}
              <span class="mono-small">${escapeHtml(formatDateTime(entry.timestamp))}</span>
            </div>
          </li>
        `).join('')}
      </ul>
    `;
  }

  async function chooseBackupDirectory() {
    setButtonBusy(el.chooseBackupDirButton, true, 'Choosing…');
    const result = await invoke('chooseBackupDirectory');
    setButtonBusy(el.chooseBackupDirButton, false);

    if (isFailure(result)) {
      const message = failureText(result, 'Could not choose a backup directory.');
      showToast('Directory selection failed', message, 'error');
      addBackupLog('Directory selection failed', message, 'error');
      return;
    }

    if (result.canceled) {
      showToast('Directory selection canceled', 'No backup destination was changed.', 'info');
      return;
    }

    state.backupDirectory = compactText(result.path, '');
    el.backupDirectoryPath.textContent = state.backupDirectory || 'No backup directory selected';
    if (state.backupDirectory) {
      showToast('Backup directory selected', state.backupDirectory, 'success');
      addBackupLog('Backup directory selected', 'The destination is ready for future backups.', 'success', state.backupDirectory);
    }
  }

  async function createBackup() {
    if (!state.backupDirectory && state.bridgeMode === 'mock') {
      showToast('Choose a backup directory first', 'A destination is required before creating a backup.', 'warning');
      el.chooseBackupDirButton.focus();
      return;
    }

    setButtonBusy(el.createBackupButton, true, 'Creating backup…');
    const result = await invoke('createBackup');
    setButtonBusy(el.createBackupButton, false);

    if (isFailure(result)) {
      const message = failureText(result, 'Driver backup failed.');
      showToast('Backup failed', message, 'error');
      addBackupLog('Driver backup failed', message, 'error');
      return;
    }

    const backup = result.backup || {};
    const path = compactText(backup.path || backup.destination, 'Backup location reported by the service');
    const exportedCount = backup.deviceCount ?? backup.exportedInfCount;
    const count = exportedCount !== undefined ? `${exportedCount} package${exportedCount === 1 ? '' : 's'}` : 'Driver packages';
    const size = backup.sizeBytes ? `, ${formatBytes(backup.sizeBytes)}` : '';
    const warning = backup.warning ? ` ${backup.warning}` : '';
    showToast('Driver backup created', path, 'success');
    addBackupLog('Driver backup created', `${count} copied${size}.${warning}`, 'success', path);
    loadActivity(false);
  }

  async function createRestorePoint() {
    setButtonBusy(el.createRestorePointButton, true, 'Creating restore point…');
    const result = await invoke('createRestorePoint');
    setButtonBusy(el.createRestorePointButton, false);

    if (isFailure(result)) {
      const message = failureText(result, 'Restore point creation failed.');
      showToast('Restore point failed', message, 'error');
      addBackupLog('Restore point failed', message, 'error');
      return;
    }

    const restorePoint = result.restorePoint || {};
    const label = compactText(restorePoint.description || restorePoint.status, 'Windows restore point');
    showToast('Restore point created', label, 'success');
    addBackupLog('Restore point created', label, 'success');
    loadActivity(false);
  }

  function rollbackEligibleDevices() {
    return asArray(state.scan?.devices)
      .filter((device) => !device.missingDriver && compactText(device.instanceId, '') && compactText(device.key || device.instanceId, ''))
      .slice()
      .sort((left, right) => `${left.deviceClass || ''} ${left.deviceName || ''}`.localeCompare(`${right.deviceClass || ''} ${right.deviceName || ''}`));
  }

  function renderRollbackDeviceOptions() {
    if (!el.rollbackDeviceSelect) {
      return;
    }
    const devices = rollbackEligibleDevices();
    const selectedKey = state.rollback.deviceKey;
    el.rollbackDeviceSelect.replaceChildren();

    if (!state.scan) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'Run a system scan first';
      el.rollbackDeviceSelect.appendChild(option);
      el.rollbackDeviceSelect.value = '';
      el.rollbackDeviceSelect.disabled = true;
      return;
    }

    if (!devices.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'No rollback-capable devices found';
      el.rollbackDeviceSelect.appendChild(option);
      el.rollbackDeviceSelect.value = '';
      el.rollbackDeviceSelect.disabled = true;
      return;
    }

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Choose a device';
    el.rollbackDeviceSelect.appendChild(placeholder);

    devices.forEach((device) => {
      const key = compactText(device.key || device.instanceId, '');
      const option = document.createElement('option');
      option.value = key;
      option.textContent = `${compactText(device.deviceName, 'Unknown device')} — ${classLabel(device.deviceClass)} / ${compactText(device.driverVersion, 'unknown version')}`;
      el.rollbackDeviceSelect.appendChild(option);
    });

    if (selectedKey && devices.some((device) => compactText(device.key || device.instanceId, '') === selectedKey)) {
      el.rollbackDeviceSelect.value = selectedKey;
    } else {
      state.rollback.deviceKey = '';
      el.rollbackDeviceSelect.value = '';
    }
    el.rollbackDeviceSelect.disabled = state.rollback.busy;
  }

  function updateRollbackControls() {
    if (!el.rollbackDriverButton) {
      return;
    }
    const hasDevice = Boolean(state.rollback.deviceKey);
    const confirmationMatches = state.rollback.confirmation === 'ROLLBACK';
    el.rollbackDriverButton.disabled = !hasDevice || !confirmationMatches || state.rollback.busy;
    if (!state.scan) {
      el.rollbackDriverButton.textContent = 'Scan required';
    } else if (!hasDevice) {
      el.rollbackDriverButton.textContent = 'Choose device';
    } else if (!confirmationMatches) {
      el.rollbackDriverButton.textContent = 'Type ROLLBACK';
    } else {
      el.rollbackDriverButton.textContent = state.rollback.busy ? 'Rolling back…' : 'Rollback driver';
    }
  }

  async function rollbackDriver() {
    if (!state.rollback.deviceKey) {
      showToast('Choose a device first', 'Run a scan and select the device whose driver should be rolled back.', 'warning');
      el.rollbackDeviceSelect.focus();
      return;
    }
    if (state.rollback.confirmation !== 'ROLLBACK') {
      showToast('Confirmation required', 'Type ROLLBACK exactly. This guard prevents accidental recovery operations.', 'warning');
      el.rollbackConfirmationInput.focus();
      return;
    }

    const device = findDevice(state.rollback.deviceKey);
    const deviceName = compactText(device?.deviceName, 'selected device');
    state.rollback.busy = true;
    el.rollbackDeviceSelect.disabled = true;
    updateRollbackControls();

    const result = await invoke('rollbackDriver', {
      deviceKey: state.rollback.deviceKey,
      confirmation: state.rollback.confirmation
    });

    state.rollback.busy = false;
    state.rollback.confirmation = '';
    el.rollbackConfirmationInput.value = '';
    el.rollbackDeviceSelect.disabled = false;

    if (isFailure(result)) {
      const message = failureText(result, 'Driver rollback failed or is unavailable.');
      showToast('Rollback unavailable', message, 'error');
      addBackupLog('Driver rollback failed', message, 'error', device?.instanceId || '');
    } else {
      const rollback = result.result || {};
      const reboot = rollback.needReboot ? ' A restart is required to complete the rollback.' : ' No restart was reported as required.';
      const message = compactText(rollback.error, `${deviceName} rollback completed.${reboot}`);
      showToast('Driver rollback completed', message, 'warning');
      addBackupLog('Driver rollback completed', message, 'warning', rollback.instanceId || device?.instanceId || '');
    }

    renderRollbackDeviceOptions();
    updateRollbackControls();
    loadActivity(false);
  }

  async function chooseInf() {
    setButtonBusy(el.chooseInfButton, true, 'Choosing…');
    const result = await invoke('chooseInf');
    setButtonBusy(el.chooseInfButton, false);

    if (isFailure(result)) {
      const message = failureText(result, 'Could not choose an INF file.');
      showToast('INF selection failed', message, 'error');
      addBackupLog('INF selection failed', message, 'error');
      return;
    }

    if (result.canceled) {
      showToast('INF selection canceled', 'No file was selected.', 'info');
      return;
    }

    state.install.infPath = compactText(result.path, '');
    state.install.confirmation = '';
    el.installConfirmationInput.value = '';
    el.infPathDisplay.value = state.install.infPath;
    updateInstallControls();
    if (state.install.infPath) {
      showToast('INF selected', 'The file has not been modified or installed.', 'info');
    }
  }

  function updateInstallControls() {
    const safeMode = Boolean(state.settings.safeMode);
    state.install.stageOnly = el.stageOnlyInput.checked;
    el.stageOnlyInput.disabled = false;
    if (el.safeModeInstallNotice) {
      el.safeModeInstallNotice.hidden = !safeMode;
    }

    const confirmationMatches = state.install.confirmation === 'INSTALL';
    const canInstall = Boolean(state.install.infPath) && confirmationMatches && !state.install.busy;
    el.installInfButton.disabled = !canInstall;

    if (!state.install.infPath) {
      el.installInfButton.textContent = 'Install INF';
    } else if (!confirmationMatches) {
      el.installInfButton.textContent = 'Type INSTALL';
    } else {
      el.installInfButton.textContent = state.install.stageOnly ? 'Stage INF' : 'Install INF';
    }
  }

  async function installInf() {
    if (!state.install.infPath) {
      showToast('No INF selected', 'Choose an INF file before installing.', 'warning');
      return;
    }
    if (state.install.confirmation !== 'INSTALL') {
      showToast('Confirmation required', 'Type INSTALL exactly. This guard prevents accidental servicing.', 'warning');
      el.installConfirmationInput.focus();
      return;
    }

    state.install.busy = true;
    updateInstallControls();
    el.installInfButton.textContent = state.install.stageOnly ? 'Staging…' : 'Installing…';

    const result = await invoke('installInf', {
      infPath: state.install.infPath,
      stageOnly: Boolean(state.install.stageOnly),
      confirmation: state.install.confirmation
    });

    state.install.busy = false;
    state.install.confirmation = '';
    el.installConfirmationInput.value = '';

    if (isFailure(result)) {
      const message = failureText(result, 'INF servicing failed.');
      showToast('INF servicing failed', message, 'error');
      addBackupLog('INF servicing failed', message, 'error', state.install.infPath);
    } else {
      const install = result.result || {};
      const staged = Boolean(install.stageOnly || state.install.stageOnly);
      const message = compactText(install.message, staged ? 'INF staged in the driver store.' : 'INF installed. Verify device status before continuing.');
      showToast(staged ? 'INF staged' : 'INF installed', message, staged ? 'success' : 'warning');
      addBackupLog(staged ? 'INF staged' : 'INF installed', message, staged ? 'success' : 'warning', state.install.infPath);
    }

    updateInstallControls();
    loadActivity(false);
  }

  function setupReportActions() {
    document.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-export-format]');
      if (!button || button.disabled) {
        return;
      }
      await exportReport(button.dataset.exportFormat);
    });
  }

  function renderReportReadiness() {
    if (!el.reportReadiness) {
      return;
    }

    const scanReady = Boolean(state.scan) && !state.scanError;
    const vendorReady = Boolean(state.updateResult) && !state.updatesError;
    const windowsReady = Boolean(state.windowsResult) && !state.windowsError;
    const activityReady = state.activity.length > 0;

    el.reportReadiness.innerHTML = `
      <div class="report-status-grid">
        ${reportCheck('System scan', scanReady, scanReady ? `${state.scan.summary.total} devices · ${formatDateTime(state.scan.scannedAt)}` : 'Run a scan for fresh inventory')}
        ${reportCheck('Vendor scan', vendorReady, vendorReady ? `${state.updateResult.summary.total} offers · ${formatDateTime(state.updateResult.generatedAt)}` : 'No vendor evidence loaded')}
        ${reportCheck('Windows Update', windowsReady, windowsReady ? `${asArray(state.windowsResult.updates).length} updates · ${formatDateTime(state.windowsResult.scannedAt)}` : 'Microsoft channel not checked')}
        ${reportCheck('Activity', activityReady, activityReady ? `${state.activity.length} entries available` : 'No audit entries yet')}
      </div>
      ${!scanReady ? '<div class="notice notice-warning notice-spaced">' : '<div class="notice notice-info notice-spaced">'}
        ${iconUse(scanReady ? 'info' : 'warning')}
        <div>
          <strong>${scanReady ? 'Report snapshot is ready.' : 'A fresh scan is recommended.'}</strong>
          <p>${scanReady ? 'Exports use the most recent data held by the DriverTrove service.' : 'You can still export what the service has, but scan first for a useful technician report.'}</p>
        </div>
      </div>
    `;
  }

  function reportCheck(label, ready, detail) {
    return `
      <div class="report-check ${ready ? 'report-check--ok' : 'report-check--warning'}">
        <strong>${escapeHtml(label)}</strong>
        <span>${escapeHtml(detail)}</span>
      </div>
    `;
  }

  async function exportReport(format) {
    if (state.exportBusy) {
      return;
    }
    state.exportBusy = format;
    renderExportBusy();

    const result = await invoke('exportReport', format);
    state.exportBusy = null;
    renderExportBusy();

    if (isFailure(result)) {
      const message = failureText(result, `Could not export ${format.toUpperCase()} report.`);
      showToast('Report export failed', message, 'error');
      state.exportLog.unshift({ format, status: 'error', message, timestamp: nowIso() });
    } else if (result.canceled) {
      showToast('Report export canceled', `${format.toUpperCase()} export was not written.`, 'info');
      state.exportLog.unshift({ format, status: 'warning', message: 'Export canceled before a file was written.', timestamp: nowIso() });
    } else {
      const path = compactText(result.path, `Report exported as ${format}`);
      showToast('Report exported', path, 'success');
      state.exportLog.unshift({ format, status: 'success', message: path, timestamp: nowIso() });
    }

    state.exportLog = state.exportLog.slice(0, 8);
    renderExportResults();
    loadActivity(false);
  }

  function renderExportBusy() {
    $$('[data-export-format]').forEach((button) => {
      button.disabled = Boolean(state.exportBusy);
      button.setAttribute('aria-busy', state.exportBusy === button.dataset.exportFormat ? 'true' : 'false');
    });
  }

  function renderExportResults() {
    if (!state.exportLog.length) {
      el.exportResults.innerHTML = noticeHtml('info', 'No exports yet this session', 'Choose JSON, CSV, or HTML. The save location is controlled by the local export dialog.');
      return;
    }

    el.exportResults.innerHTML = `
      <ul class="log-list">
        ${state.exportLog.map((entry) => `
          <li class="log-item log-item--${entry.status}">
            <div>
              <strong>${escapeHtml(entry.format.toUpperCase())} export ${entry.status === 'success' ? 'completed' : entry.status === 'warning' ? 'canceled' : 'failed'}</strong>
              <span>${escapeHtml(entry.message)}</span>
              <span class="mono-small">${escapeHtml(formatDateTime(entry.timestamp))}</span>
            </div>
          </li>
        `).join('')}
      </ul>
    `;
  }

  function setupActivityControls() {
    el.reloadActivityButton.addEventListener('click', () => loadActivity(true));
    el.activityFilter.addEventListener('change', () => {
      state.activityFilter = el.activityFilter.value;
      renderActivity();
    });
  }

  async function loadActivity(showFeedback) {
    if (state.activityLoading) {
      return;
    }
    state.activityLoading = true;
    state.activityError = null;
    renderActivity();
    renderOverviewActivity();

    const result = await invoke('getActivity');
    state.activityLoading = false;

    if (!isFailure(result) && Array.isArray(result.entries)) {
      state.activity = result.entries.map(normalizeActivityEntry);
      state.activityError = null;
      if (showFeedback) {
        showToast('Activity refreshed', `${state.activity.length} entries loaded.`, 'success');
      }
    } else {
      state.activityError = failureText(result, 'Activity could not be loaded.');
      if (showFeedback) {
        showToast('Activity load failed', state.activityError, 'error');
      }
    }

    renderActivity();
    renderOverviewActivity();
    renderReportReadiness();
  }

  function activityMatchesFilter(entry) {
    if (state.activityFilter === 'all') {
      return true;
    }
    if (state.activityFilter === 'backup') {
      return ['backup', 'restore', 'restore-point'].includes(entry.type);
    }
    if (state.activityFilter === 'install') {
      return ['install', 'inf', 'servicing', 'driver-stage', 'driver-install', 'driver-rollback'].includes(entry.type);
    }
    if (state.activityFilter === 'update') {
      return ['update', 'updates', 'download', 'catalog'].includes(entry.type);
    }
    if (state.activityFilter === 'export') {
      return ['export', 'report'].includes(entry.type);
    }
    return entry.type === state.activityFilter;
  }

  function activityItemHtml(entry) {
    return `
      <article class="activity-item activity-item--${escapeAttribute(entry.status)}">
        <div>
          <strong>${escapeHtml(entry.title)} <span class="activity-kind">${escapeHtml(entry.type)}</span></strong>
          ${entry.message ? `<p>${escapeHtml(entry.message)}</p>` : ''}
        </div>
        <time datetime="${escapeAttribute(entry.timestamp)}">${escapeHtml(formatDateTime(entry.timestamp))}</time>
      </article>
    `;
  }

  function renderActivity() {
    if (state.activityLoading) {
      el.activityStatusRegion.innerHTML = '';
      el.activityList.innerHTML = loadingBlock('Loading activity');
      return;
    }

    if (state.activityError) {
      el.activityStatusRegion.innerHTML = noticeHtml('error', 'Activity unavailable', state.activityError);
      el.activityList.innerHTML = stateBlock('error', 'Audit trail unavailable', 'The activity service returned an error.');
      return;
    }

    el.activityStatusRegion.innerHTML = '';
    const entries = state.activity.filter(activityMatchesFilter);
    if (!entries.length) {
      el.activityList.innerHTML = stateBlock('empty', 'No activity entries', state.activityFilter === 'all' ? 'Actions will appear here as they are recorded.' : 'No entries match this activity filter.');
      return;
    }

    el.activityList.innerHTML = entries.map(activityItemHtml).join('');
  }

  function settingsFromResponse(result) {
    if (!result || result.ok === false) {
      return null;
    }
    const settings = result.settings && typeof result.settings === 'object' ? result.settings : result;
    return {
      safeMode: typeof settings.safeMode === 'boolean' ? settings.safeMode : DEFAULT_SETTINGS.safeMode,
      includeMicrosoftDrivers: typeof settings.includeMicrosoftDrivers === 'boolean' ? settings.includeMicrosoftDrivers : DEFAULT_SETTINGS.includeMicrosoftDrivers,
      scanOnLaunch: typeof settings.scanOnLaunch === 'boolean' ? settings.scanOnLaunch : DEFAULT_SETTINGS.scanOnLaunch,
      ...(typeof settings.backupDirectory === 'string' ? { backupDirectory: settings.backupDirectory } : {}),
      ...(settings.lastBackupAt ? { lastBackupAt: settings.lastBackupAt } : {}),
      ...(settings.lastBackupPath ? { lastBackupPath: settings.lastBackupPath } : {}),
      ...(settings.lastRestorePointAt ? { lastRestorePointAt: settings.lastRestorePointAt } : {})
    };
  }

  function setupSettingsControls() {
    el.settingsList.addEventListener('change', async (event) => {
      const input = event.target.closest('input[data-setting]');
      if (!input) {
        return;
      }
      await updateSetting(input.dataset.setting, input.checked, input);
    });
  }

  async function loadSettings(showErrors = true) {
    const result = await invoke('getSettings');
    const settings = settingsFromResponse(result);
    if (settings) {
      state.settings = settings;
      state.settingsLoaded = true;
      state.settingsError = null;
      if (typeof settings.backupDirectory === 'string' && settings.backupDirectory) {
        state.backupDirectory = settings.backupDirectory;
        el.backupDirectoryPath.textContent = settings.backupDirectory;
      }
    } else {
      state.settings = { ...DEFAULT_SETTINGS };
      state.settingsLoaded = false;
      state.settingsError = failureText(result, 'Settings could not be loaded. Conservative defaults are being used.');
      if (showErrors) {
        showToast('Settings unavailable', state.settingsError, 'warning');
      }
    }
    renderSettings();
  }

  function renderSettings() {
    if (el.settingsStatusRegion) {
      el.settingsStatusRegion.innerHTML = state.settingsError ? noticeHtml('warning', 'Using default settings', state.settingsError) : '';
    }
    $$('input[data-setting]', el.settingsList).forEach((input) => {
      input.checked = Boolean(state.settings[input.dataset.setting]);
    });
    updateInstallControls();
  }

  async function updateSetting(key, value, input) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key)) {
      showToast('Unknown setting', `${key} is not supported by this renderer.`, 'error');
      input.checked = !value;
      return;
    }

    input.disabled = true;
    const result = await invoke('setSettings', { [key]: value });
    input.disabled = false;

    if (isFailure(result)) {
      input.checked = Boolean(state.settings[key]);
      showToast('Setting not saved', failureText(result, `Could not save ${key}.`), 'error');
      return;
    }

    const settings = settingsFromResponse(result);
    if (settings) {
      state.settings = settings;
    } else {
      state.settings[key] = value;
    }
    state.settingsError = null;
    renderSettings();
    showToast('Setting saved', `${key} is now ${state.settings[key] ? 'enabled' : 'disabled'}.`, 'success');
    loadActivity(false);
  }

  async function loadEnvironment() {
    const result = await invoke('getEnvironment');
    if (!isFailure(result)) {
      state.environment = result;
    } else {
      state.environment = {
        ok: false,
        platform: 'unknown',
        isPackaged: false,
        versions: {},
        error: failureText(result)
      };
    }
    renderEnvironment();
  }

  function renderEnvironment() {
    const environment = state.environment;
    if (!environment) {
      el.environmentList.innerHTML = '<dt>Status</dt><dd>Loading…</dd>';
      return;
    }

    const versions = environment.versions && typeof environment.versions === 'object' ? environment.versions : {};
    const rows = [
      ['Bridge', state.bridgeMode === 'electron' ? 'Electron bridge' : state.bridgeMode === 'partial' ? 'Partial bridge + mock fallback' : 'Mock browser data'],
      ['Platform', compactText(environment.platform, 'Unknown')],
      ['Packaged', environment.isPackaged ? 'Yes' : 'No'],
      ['Administrator', environment.elevated === true ? 'Yes' : environment.elevated === false ? 'No — backups and servicing will require elevation' : 'Unknown'],
      ['App', compactText(versions.app || versions.drivertrove, 'Unknown')],
      ['Electron', compactText(versions.electron, 'Unavailable')],
      ['Chromium', compactText(versions.chrome || versions.chromium, 'Unavailable')],
      ['Node', compactText(versions.node, 'Unavailable')]
    ];

    el.environmentList.innerHTML = rows.map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>`).join('');
  }

  function renderInitialStates() {
    renderGlobalScanButton();
    renderScanDependentSections();
    renderUpdates();
    renderWindowsUpdates();
    renderBackupLog();
    renderReportReadiness();
    renderExportResults();
    renderActivity();
    renderSettings();
    renderEnvironment();
  }

  async function init() {
    cacheElements();
    updateConnectionCard();
    setupNavigation();
    setupGlobalActions();
    setupDeviceControls();
    setupDrawer();
    setupUpdateActions();
    setupBackupActions();
    setupReportActions();
    setupActivityControls();
    setupSettingsControls();
    renderInitialStates();

    const requestedPage = window.location.hash ? window.location.hash.replace('#', '') : 'overview';
    navigateTo(document.getElementById(`page-${requestedPage}`) ? requestedPage : 'overview', false);

    await Promise.all([
      loadSettings(false),
      loadActivity(false),
      loadEnvironment()
    ]);

    updateConnectionCard();
    renderEnvironment();

    if (state.settings.scanOnLaunch) {
      scanSystem({ manual: false, automatic: true });
    }
  }

  init();
})();

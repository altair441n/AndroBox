const {describe, it} = require('node:test');
const assert = require('node:assert/strict');
const AdmZip = require('adm-zip');
const {
  parseApkPackage,
  parseBinaryXml,
  parseResourceTable
} = require('../src/script/apk-manifest');

const RES_STRING_POOL = 0x0001;
const RES_TABLE = 0x0002;
const RES_XML = 0x0003;
const RES_XML_START_ELEMENT = 0x0102;
const RES_XML_RESOURCE_MAP = 0x0180;
const RES_TABLE_PACKAGE = 0x0200;
const RES_TABLE_TYPE = 0x0201;

const FLAG_UTF8 = 1 << 8;
const FLAG_COMPACT = 0x0008;
const TYPE_FLAG_SPARSE = 0x01;
const TYPE_FLAG_OFFSET16 = 0x02;

const TYPE_REFERENCE = 0x01;
const TYPE_STRING = 0x03;
const TYPE_INT_DEC = 0x10;
const NO_ENTRY = 0xffffffff;

const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
]);

function pad4(buf) {
  const rem = buf.length % 4;
  return rem === 0 ? buf : Buffer.concat([buf, Buffer.alloc(4 - rem)]);
}

function buildStringPool(strings) {
  const offsets = [];
  const dataParts = [];
  let cursor = 0;
  for (const str of strings) {
    offsets.push(cursor);
    const utf8 = Buffer.from(str, 'utf8');
    const charLen = str.length;
    const header = Buffer.from([charLen, utf8.length]);
    const entry = Buffer.concat([header, utf8, Buffer.from([0])]);
    dataParts.push(entry);
    cursor += entry.length;
  }
  const offsetTable = Buffer.alloc(strings.length * 4);
  offsets.forEach((off, idx) => offsetTable.writeUInt32LE(off, idx * 4));
  const dataBuf = pad4(Buffer.concat(dataParts));
  const headerSize = 28;
  const stringsStart = headerSize + offsetTable.length;
  const totalSize = stringsStart + dataBuf.length;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(RES_STRING_POOL, 0);
  header.writeUInt16LE(headerSize, 2);
  header.writeUInt32LE(totalSize, 4);
  header.writeUInt32LE(strings.length, 8);
  header.writeUInt32LE(0, 12);
  header.writeUInt32LE(FLAG_UTF8, 16);
  header.writeUInt32LE(stringsStart, 20);
  header.writeUInt32LE(0, 24);
  return Buffer.concat([header, offsetTable, dataBuf]);
}

function buildBinaryXml({strings, resourceMap = [], elements}) {
  const chunks = [buildStringPool(strings)];

  if (resourceMap.length) {
    const mapBuf = Buffer.alloc(8 + resourceMap.length * 4);
    mapBuf.writeUInt16LE(RES_XML_RESOURCE_MAP, 0);
    mapBuf.writeUInt16LE(8, 2);
    mapBuf.writeUInt32LE(mapBuf.length, 4);
    resourceMap.forEach((id, idx) => mapBuf.writeUInt32LE(id >>> 0, 8 + idx * 4));
    chunks.push(mapBuf);
  }

  for (const el of elements) {
    const attrs = el.attrs || [];
    const headerSize = 16;
    const extSize = 20;
    const attrSize = 20;
    const totalSize = headerSize + extSize + attrs.length * attrSize;
    const buf = Buffer.alloc(totalSize);
    buf.writeUInt16LE(RES_XML_START_ELEMENT, 0);
    buf.writeUInt16LE(headerSize, 2);
    buf.writeUInt32LE(totalSize, 4);
    buf.writeUInt32LE(1, 8); // lineNumber
    buf.writeUInt32LE(NO_ENTRY, 12); // comment

    const ext = headerSize;
    buf.writeUInt32LE(NO_ENTRY, ext); // ns
    buf.writeUInt32LE(el.nameIndex, ext + 4);
    buf.writeUInt16LE(extSize, ext + 8); // attributeStart
    buf.writeUInt16LE(attrSize, ext + 10); // attributeSize
    buf.writeUInt16LE(attrs.length, ext + 12);

    attrs.forEach((attr, idx) => {
      const a = ext + extSize + idx * attrSize;
      buf.writeUInt32LE(attr.nsIndex === undefined ? NO_ENTRY : attr.nsIndex, a);
      buf.writeUInt32LE(attr.nameIndex, a + 4);
      buf.writeUInt32LE(attr.rawIndex === undefined ? NO_ENTRY : attr.rawIndex, a + 8);
      buf.writeUInt16LE(8, a + 12); // Res_value.size
      buf.writeUInt8(0, a + 14);
      buf.writeUInt8(attr.type, a + 15);
      buf.writeUInt32LE(attr.data >>> 0, a + 16);
    });
    chunks.push(buf);
  }

  const body = Buffer.concat(chunks);
  const root = Buffer.alloc(8);
  root.writeUInt16LE(RES_XML, 0);
  root.writeUInt16LE(8, 2);
  root.writeUInt32LE(8 + body.length, 4);
  return Buffer.concat([root, body]);
}

function buildTypeChunk({
  typeId,
  flags = 0,
  density = 0,
  language = '',
  country = '',
  entries = [],
  entryCount
}) {
  const isSparse = (flags & TYPE_FLAG_SPARSE) !== 0;
  const isOffset16 = !isSparse && (flags & TYPE_FLAG_OFFSET16) !== 0;
  const maxId = entries.reduce((max, item) => (item && item.id > max ? item.id : max), -1);
  const count = entryCount !== undefined ? entryCount : (isSparse ? entries.length : maxId + 1);

  const entryBuffers = [];
  const relOffsets = new Map();
  let dataCursor = 0;

  for (const item of entries) {
    if (item == null) continue;
    relOffsets.set(item.id, dataCursor);
    let entryBuf;
    if (item.compact) {
      entryBuf = Buffer.alloc(8);
      entryBuf.writeUInt16LE(item.keyIndex, 0);
      entryBuf.writeUInt16LE(FLAG_COMPACT | ((item.type & 0xff) << 8), 2);
      entryBuf.writeUInt32LE(item.data >>> 0, 4);
    } else {
      entryBuf = Buffer.alloc(16);
      entryBuf.writeUInt16LE(8, 0);
      entryBuf.writeUInt16LE(0, 2);
      entryBuf.writeUInt32LE(item.keyIndex, 4);
      entryBuf.writeUInt16LE(8, 8);
      entryBuf.writeUInt8(0, 10);
      entryBuf.writeUInt8(item.type, 11);
      entryBuf.writeUInt32LE(item.data >>> 0, 12);
    }
    entryBuffers.push(entryBuf);
    dataCursor += entryBuf.length;
  }

  const configSize = 32;
  const headerSize = 20 + configSize;
  let offsetTable;
  if (isSparse) {
    offsetTable = Buffer.alloc(entries.length * 4);
    entries.forEach((item, idx) => {
      offsetTable.writeUInt16LE(item.id, idx * 4);
      offsetTable.writeUInt16LE(relOffsets.get(item.id) / 4, idx * 4 + 2);
    });
  } else if (isOffset16) {
    offsetTable = Buffer.alloc(count * 2);
    for (let i = 0; i < count; i++) {
      const off = relOffsets.has(i) ? relOffsets.get(i) / 4 : 0xffff;
      offsetTable.writeUInt16LE(off, i * 2);
    }
    offsetTable = pad4(offsetTable);
  } else {
    offsetTable = Buffer.alloc(count * 4);
    for (let i = 0; i < count; i++) {
      const off = relOffsets.has(i) ? relOffsets.get(i) : NO_ENTRY;
      offsetTable.writeUInt32LE(off, i * 4);
    }
  }

  const entriesData = Buffer.concat(entryBuffers);
  const entriesStart = headerSize + offsetTable.length;
  const totalSize = entriesStart + entriesData.length;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(RES_TABLE_TYPE, 0);
  header.writeUInt16LE(headerSize, 2);
  header.writeUInt32LE(totalSize, 4);
  header.writeUInt8(typeId, 8);
  header.writeUInt8(flags, 9);
  header.writeUInt32LE(isSparse ? entries.length : count, 12);
  header.writeUInt32LE(entriesStart, 16);
  header.writeUInt32LE(configSize, 20);
  if (language.length === 2) {
    header.writeUInt8(language.charCodeAt(0), 20 + 8);
    header.writeUInt8(language.charCodeAt(1), 20 + 9);
  }
  if (country.length === 2) {
    header.writeUInt8(country.charCodeAt(0), 20 + 10);
    header.writeUInt8(country.charCodeAt(1), 20 + 11);
  }
  header.writeUInt16LE(density, 20 + 14);

  return Buffer.concat([header, offsetTable, entriesData]);
}

function buildResourceTable({packageId = 0x7f, globalStrings, typeStrings, keyStrings, typeChunks}) {
  const globalPool = buildStringPool(globalStrings);
  const typePool = buildStringPool(typeStrings);
  const keyPool = buildStringPool(keyStrings);

  const pkgHeaderSize = 288;
  const typeStringsOffset = pkgHeaderSize;
  const keyStringsOffset = pkgHeaderSize + typePool.length;
  const pkgBody = Buffer.concat([typePool, keyPool, ...typeChunks]);
  const pkgHeader = Buffer.alloc(pkgHeaderSize);
  pkgHeader.writeUInt16LE(RES_TABLE_PACKAGE, 0);
  pkgHeader.writeUInt16LE(pkgHeaderSize, 2);
  pkgHeader.writeUInt32LE(pkgHeaderSize + pkgBody.length, 4);
  pkgHeader.writeUInt32LE(packageId >>> 0, 8);
  pkgHeader.writeUInt32LE(typeStringsOffset, 268);
  pkgHeader.writeUInt32LE(keyStringsOffset, 276);
  pkgHeader.writeUInt32LE(0, 284); // typeIdOffset

  const pkgChunk = Buffer.concat([pkgHeader, pkgBody]);
  const tableHeader = Buffer.alloc(12);
  tableHeader.writeUInt16LE(RES_TABLE, 0);
  tableHeader.writeUInt16LE(12, 2);
  tableHeader.writeUInt32LE(12 + globalPool.length + pkgChunk.length, 4);
  tableHeader.writeUInt32LE(1, 8); // packageCount
  return Buffer.concat([tableHeader, globalPool, pkgChunk]);
}

describe('apk-manifest binary AXML/ARSC parser', () => {
  it('resolves TYPE_STRING from typedValue.data when rawValue is NO_ENTRY, uses resourceMap for stripped names, protects android namespace, and combines versionCodeMajor', () => {
    const ANDROID_NS = 'http://schemas.android.com/apk/res/android';
    const CUSTOM_NS = 'http://example.com/custom';
    // 字符串池中故意把 android:* 属性名置空，靠 resourceMap 还原
    const strings = [
      '', // 0 -> label (0x01010001)
      '', // 1 -> versionCode (0x0101021b)
      '', // 2 -> versionName (0x0101021c)
      '', // 3 -> minSdkVersion (0x0101020c)
      '', // 4 -> targetSdkVersion (0x01010270)
      '', // 5 -> versionCodeMajor (0x01010576)
      '', // 6 -> name (0x01010003)
      'manifest', // 7
      'uses-sdk', // 8
      'uses-permission', // 9
      'application', // 10
      'package', // 11
      'com.example.demo', // 12
      '2.5.0', // 13
      'Demo App', // 14
      'android.permission.INTERNET', // 15
      ANDROID_NS, // 16
      CUSTOM_NS, // 17
      'label', // 18
      'Wrong Custom Label' // 19
    ];
    const resourceMap = [
      0x01010001,
      0x0101021b,
      0x0101021c,
      0x0101020c,
      0x01010270,
      0x01010576,
      0x01010003
    ];

    const manifest = buildBinaryXml({
      strings,
      resourceMap,
      elements: [
        {
          nameIndex: 7, // manifest
          attrs: [
            // rawIndex 故意设为 NO_ENTRY，检验从 typedValue.data 取字符串
            {nameIndex: 11, rawIndex: NO_ENTRY, type: TYPE_STRING, data: 12},
            {nsIndex: 16, nameIndex: 1, type: TYPE_INT_DEC, data: 42},
            {nsIndex: 16, nameIndex: 5, type: TYPE_INT_DEC, data: 1}, // versionCodeMajor = 1
            {nsIndex: 16, nameIndex: 2, rawIndex: NO_ENTRY, type: TYPE_STRING, data: 13}
          ]
        },
        {
          nameIndex: 8, // uses-sdk
          attrs: [
            // minSdkVersion 指向 @integer/min_sdk (0x7f020000)
            {nsIndex: 16, nameIndex: 3, type: TYPE_REFERENCE, data: 0x7f020000},
            {nsIndex: 16, nameIndex: 4, type: TYPE_INT_DEC, data: 35}
          ]
        },
        {
          nameIndex: 9, // uses-permission
          attrs: [
            {nsIndex: 16, nameIndex: 6, rawIndex: NO_ENTRY, type: TYPE_STRING, data: 15}
          ]
        },
        {
          nameIndex: 10, // application
          attrs: [
            {nsIndex: 16, nameIndex: 0, rawIndex: NO_ENTRY, type: TYPE_STRING, data: 14},
            // 非 android 命名空间的同名 label 不应覆盖 android:label
            {nsIndex: 17, nameIndex: 18, rawIndex: 19, type: TYPE_STRING, data: 19}
          ]
        }
      ]
    });

    const arsc = buildResourceTable({
      globalStrings: [],
      typeStrings: ['string', 'integer'],
      keyStrings: ['min_sdk'],
      typeChunks: [
        buildTypeChunk({
          typeId: 2,
          entries: [{id: 0, keyIndex: 0, type: TYPE_INT_DEC, data: 26}]
        })
      ]
    });

    const zip = new AdmZip();
    zip.addFile('AndroidManifest.xml', manifest);
    zip.addFile('resources.arsc', arsc);

    const parsed = parseApkPackage(zip);
    assert.equal(parsed.packageName, 'com.example.demo');
    assert.equal(parsed.versionName, '2.5.0');
    // (1 << 32) | 42 = 4294967338
    assert.equal(parsed.versionCode, '4294967338');
    assert.equal(parsed.sdkVersion, '26');
    assert.equal(parsed.targetSdkVersion, '35');
    assert.equal(parsed.appName, 'Demo App');
    assert.deepEqual(parsed.permissions, ['android.permission.INTERNET']);
  });

  it('parses ARSC with FLAG_SPARSE, FLAG_OFFSET16 + FLAG_COMPACT, default locale priority, and packageId >= 0x80', () => {
    const arsc = buildResourceTable({
      packageId: 0x80,
      globalStrings: [
        'Localized Arabic Name', // 0
        'Default App Name', // 1
        'res/mipmap-nodpi/ic_launcher.png', // 2
        'res/mipmap-xxxhdpi/ic_launcher.png' // 3
      ],
      typeStrings: ['string', 'mipmap'],
      keyStrings: ['app_name', 'ic_launcher'],
      typeChunks: [
        // 故意把非默认语言 ar 放在默认配置之前，使用 FLAG_SPARSE
        buildTypeChunk({
          typeId: 1,
          flags: TYPE_FLAG_SPARSE,
          language: 'ar',
          entries: [{id: 5, keyIndex: 0, type: TYPE_STRING, data: 0, compact: true}]
        }),
        // 默认语言使用 FLAG_OFFSET16 + FLAG_COMPACT
        buildTypeChunk({
          typeId: 1,
          flags: TYPE_FLAG_OFFSET16,
          entryCount: 6,
          entries: [{id: 5, keyIndex: 0, type: TYPE_STRING, data: 1, compact: true}]
        }),
        // NODPI (0xffff) 不应压过 xxxhdpi (640)
        buildTypeChunk({
          typeId: 2,
          flags: TYPE_FLAG_OFFSET16,
          density: 0xffff,
          entryCount: 1,
          entries: [{id: 0, keyIndex: 1, type: TYPE_STRING, data: 2, compact: true}]
        }),
        buildTypeChunk({
          typeId: 2,
          flags: TYPE_FLAG_OFFSET16,
          density: 640,
          entryCount: 1,
          entries: [{id: 0, keyIndex: 1, type: TYPE_STRING, data: 3, compact: true}]
        })
      ]
    });

    const table = parseResourceTable(arsc);
    const labelEntries = table.values.get(0x80010005);
    assert.ok(labelEntries && labelEntries.length === 2);

    const manifest = buildBinaryXml({
      strings: ['manifest', 'application', 'package', 'com.pkg80.app', 'label', 'icon'],
      elements: [
        {
          nameIndex: 0,
          attrs: [{nameIndex: 2, rawIndex: 3, type: TYPE_STRING, data: 3}]
        },
        {
          nameIndex: 1,
          attrs: [
            {nameIndex: 4, type: TYPE_REFERENCE, data: 0x80010005},
            {nameIndex: 5, type: TYPE_REFERENCE, data: 0x80020000}
          ]
        }
      ]
    });

    const zip = new AdmZip();
    zip.addFile('AndroidManifest.xml', manifest);
    zip.addFile('resources.arsc', arsc);
    zip.addFile('res/mipmap-nodpi/ic_launcher.png', TINY_PNG);
    zip.addFile('res/mipmap-xxxhdpi/ic_launcher.png', TINY_PNG);

    const parsed = parseApkPackage(zip);
    assert.equal(parsed.appName, 'Default App Name');
    assert.equal(parsed.iconPath, 'res/mipmap-xxxhdpi/ic_launcher.png');
  });

  it('picks <foreground> over <background> in adaptive icons, supports nested XML & split extraZips, and falls back to roundIcon', () => {
    // 1. 自适应图标：<background> 在前（PNG），<foreground> 在后（嵌套 <inset> XML -> 分包里的 PNG）
    const adaptiveXml = buildBinaryXml({
      strings: ['adaptive-icon', 'background', 'foreground', 'drawable'],
      elements: [
        {nameIndex: 0, attrs: []},
        {nameIndex: 1, attrs: [{nameIndex: 3, type: TYPE_REFERENCE, data: 0x7f020001}]},
        {nameIndex: 2, attrs: [{nameIndex: 3, type: TYPE_REFERENCE, data: 0x7f020002}]}
      ]
    });
    const insetXml = buildBinaryXml({
      strings: ['inset', 'drawable'],
      elements: [
        {nameIndex: 0, attrs: [{nameIndex: 1, type: TYPE_REFERENCE, data: 0x7f020003}]}
      ]
    });
    const arsc = buildResourceTable({
      globalStrings: [
        'res/mipmap-anydpi-v26/ic_launcher.xml', // 0
        'res/drawable-xxhdpi/ic_launcher_background.png', // 1
        'res/drawable/ic_launcher_fg_inset.xml', // 2
        'res/drawable-xxhdpi/ic_launcher_foreground.png' // 3
      ],
      typeStrings: ['mipmap', 'drawable'],
      keyStrings: ['ic_launcher', 'ic_launcher_background', 'ic_launcher_fg_inset', 'ic_launcher_foreground'],
      typeChunks: [
        buildTypeChunk({
          typeId: 1,
          entries: [{id: 0, keyIndex: 0, type: TYPE_STRING, data: 0}]
        }),
        buildTypeChunk({
          typeId: 2,
          entries: [
            {id: 1, keyIndex: 1, type: TYPE_STRING, data: 1},
            {id: 2, keyIndex: 2, type: TYPE_STRING, data: 2},
            {id: 3, keyIndex: 3, type: TYPE_STRING, data: 3}
          ]
        })
      ]
    });
    const manifest = buildBinaryXml({
      strings: ['manifest', 'application', 'package', 'com.adaptive.app', 'icon'],
      elements: [
        {nameIndex: 0, attrs: [{nameIndex: 2, rawIndex: 3, type: TYPE_STRING, data: 3}]},
        {nameIndex: 1, attrs: [{nameIndex: 4, type: TYPE_REFERENCE, data: 0x7f010000}]}
      ]
    });

    const baseZip = new AdmZip();
    baseZip.addFile('AndroidManifest.xml', manifest);
    baseZip.addFile('resources.arsc', arsc);
    baseZip.addFile('res/mipmap-anydpi-v26/ic_launcher.xml', adaptiveXml);
    baseZip.addFile('res/drawable/ic_launcher_fg_inset.xml', insetXml);
    baseZip.addFile('res/drawable-xxhdpi/ic_launcher_background.png', TINY_PNG);

    // 前景 PNG 放在密度分包里（模拟 App Bundle 分包）
    const splitDensityZip = new AdmZip();
    splitDensityZip.addFile('res/drawable-xxhdpi/ic_launcher_foreground.png', TINY_PNG);

    const parsed = parseApkPackage(baseZip, {extraZips: [splitDensityZip]});
    assert.equal(parsed.iconPath, 'res/drawable-xxhdpi/ic_launcher_foreground.png');

    // 2. icon 无栅格图时回退 roundIcon
    const roundZip = new AdmZip();
    const roundManifest = buildBinaryXml({
      strings: ['manifest', 'application', 'package', 'com.round.app', 'icon', 'roundIcon'],
      elements: [
        {nameIndex: 0, attrs: [{nameIndex: 2, rawIndex: 3, type: TYPE_STRING, data: 3}]},
        {
          nameIndex: 1,
          attrs: [
            {nameIndex: 4, type: TYPE_REFERENCE, data: 0x7f010000},
            {nameIndex: 5, type: TYPE_REFERENCE, data: 0x7f010001}
          ]
        }
      ]
    });
    const roundArsc = buildResourceTable({
      globalStrings: ['res/drawable/vector_only.xml', 'res/mipmap-xxhdpi/ic_launcher_round.png'],
      typeStrings: ['mipmap'],
      keyStrings: ['ic_launcher', 'ic_launcher_round'],
      typeChunks: [
        buildTypeChunk({
          typeId: 1,
          entries: [
            {id: 0, keyIndex: 0, type: TYPE_STRING, data: 0},
            {id: 1, keyIndex: 1, type: TYPE_STRING, data: 1}
          ]
        })
      ]
    });
    roundZip.addFile('AndroidManifest.xml', roundManifest);
    roundZip.addFile('resources.arsc', roundArsc);
    roundZip.addFile('res/mipmap-xxhdpi/ic_launcher_round.png', TINY_PNG);
    assert.equal(parseApkPackage(roundZip).iconPath, 'res/mipmap-xxhdpi/ic_launcher_round.png');

    // 3. fallback 图标优先选 ic_launcher.png 而不是更高密度的 ic_launcher_background.png
    const fallbackZip = new AdmZip();
    fallbackZip.addFile('AndroidManifest.xml', buildBinaryXml({
      strings: ['manifest', 'application', 'package', 'com.fallback.app'],
      elements: [
        {nameIndex: 0, attrs: [{nameIndex: 2, rawIndex: 3, type: TYPE_STRING, data: 3}]},
        {nameIndex: 1, attrs: []}
      ]
    }));
    fallbackZip.addFile('res/mipmap-xxxhdpi/ic_launcher_background.png', TINY_PNG);
    fallbackZip.addFile('res/mipmap-xxhdpi/ic_launcher.png', TINY_PNG);
    assert.equal(parseApkPackage(fallbackZip).iconPath, 'res/mipmap-xxhdpi/ic_launcher.png');
  });

  it('handles malformed binary XML safely without throwing', () => {
    const truncated = Buffer.from([0x03, 0x00, 0x08, 0x00, 0x20, 0x00, 0x00, 0x00, 0x01, 0x00]);
    assert.deepEqual(parseBinaryXml(truncated), []);
  });
});

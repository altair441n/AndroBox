const AdmZip = require('adm-zip');

const RES_STRING_POOL = 0x0001;
const RES_TABLE = 0x0002;
const RES_XML = 0x0003;
const RES_XML_START_ELEMENT = 0x0102;
const RES_XML_RESOURCE_MAP = 0x0180;
const RES_TABLE_PACKAGE = 0x0200;
const RES_TABLE_TYPE = 0x0201;
const RES_TABLE_TYPE_SPEC = 0x0202;

const FLAG_UTF8 = 1 << 8;
const FLAG_COMPLEX = 0x0001;
const FLAG_COMPACT = 0x0008;
const NO_ENTRY = 0xffffffff;

const TYPE_REFERENCE = 0x01;
const TYPE_ATTRIBUTE = 0x02;
const TYPE_STRING = 0x03;
const TYPE_DYNAMIC_REFERENCE = 0x07;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;
const TYPE_INT_BOOLEAN = 0x12;

const IMAGE_EXT = /\.(png|jpg|jpeg|webp|gif|bmp)$/i;
const DENSITY_RANK = {xxxhdpi: 640, xxhdpi: 480, xhdpi: 320, hdpi: 240, mdpi: 160, ldpi: 120};
// 展示顺序：64 位在前，同位宽按常见程度排
const ABI_ORDER = ['arm64-v8a', 'armeabi-v7a', 'armeabi', 'x86_64', 'x86', 'riscv64', 'mips64', 'mips'];

function readChunk(buffer, offset) {
  if (offset + 8 > buffer.length) return null;
  const type = buffer.readUInt16LE(offset);
  const headerSize = buffer.readUInt16LE(offset + 2);
  const size = buffer.readUInt32LE(offset + 4);
  if (size < 8 || offset + size > buffer.length) return null;
  return {type, headerSize, size, offset};
}

function decodeLength8(buffer, offset) {
  let length = buffer[offset++];
  if (length & 0x80) length = ((length & 0x7f) << 8) | buffer[offset++];
  return {length, offset};
}

function decodeLength16(buffer, offset) {
  let length = buffer.readUInt16LE(offset);
  offset += 2;
  if (length & 0x8000) {
    length = ((length & 0x7fff) << 16) | buffer.readUInt16LE(offset);
    offset += 2;
  }
  return {length, offset};
}

function parseStringPool(buffer, chunk) {
  if (!chunk || chunk.offset + 28 > buffer.length) return [];
  const start = chunk.offset;
  const end = Math.min(start + chunk.size, buffer.length);
  const stringCount = buffer.readUInt32LE(start + 8);
  const flags = buffer.readUInt32LE(start + 16);
  const stringsStart = buffer.readUInt32LE(start + 20);
  const utf8 = (flags & FLAG_UTF8) !== 0;
  const maxEntries = Math.floor(Math.max(0, end - (start + 28)) / 4);
  const count = Math.min(stringCount, maxEntries);
  const strings = new Array(count);

  for (let i = 0; i < count; i++) {
    const stringOffset = start + stringsStart + buffer.readUInt32LE(start + 28 + i * 4);
    if (stringOffset < start || stringOffset >= end) {
      strings[i] = '';
      continue;
    }
    if (utf8) {
      const chars = decodeLength8(buffer, stringOffset);
      if (chars.offset >= end) {
        strings[i] = '';
        continue;
      }
      const bytes = decodeLength8(buffer, chars.offset);
      strings[i] = buffer.toString('utf8', bytes.offset, Math.min(bytes.offset + bytes.length, end));
    } else {
      if (stringOffset + 2 > end) {
        strings[i] = '';
        continue;
      }
      const chars = decodeLength16(buffer, stringOffset);
      strings[i] = buffer.toString('utf16le', chars.offset, Math.min(chars.offset + chars.length * 2, end));
    }
  }
  return strings;
}

function poolString(strings, index) {
  if (index === undefined || index === NO_ENTRY || index < 0 || index >= strings.length) return '';
  return strings[index] || '';
}

function readResValue(buffer, offset) {
  return {
    size: buffer.readUInt16LE(offset),
    type: buffer[offset + 3],
    data: buffer.readUInt32LE(offset + 4)
  };
}

function parseBinaryXml(buffer) {
  const root = readChunk(buffer, 0);
  if (!root || (root.type !== RES_XML && root.type !== 0x0000)) return [];

  let strings = [];
  const elements = [];
  let offset = root.offset + root.headerSize;

  while (offset < root.offset + root.size) {
    const chunk = readChunk(buffer, offset);
    if (!chunk) break;
    if (chunk.type === RES_STRING_POOL) {
      strings = parseStringPool(buffer, chunk);
    } else if (chunk.type === RES_XML_START_ELEMENT) {
      const ext = chunk.offset + chunk.headerSize;
      const name = poolString(strings, buffer.readUInt32LE(ext + 4));
      const attributeStart = buffer.readUInt16LE(ext + 8);
      const attributeSize = buffer.readUInt16LE(ext + 10);
      const attributeCount = buffer.readUInt16LE(ext + 12);
      const attrs = {};
      for (let i = 0; i < attributeCount; i++) {
        const attr = ext + attributeStart + i * attributeSize;
        const attrName = poolString(strings, buffer.readUInt32LE(attr + 4));
        if (!attrName) continue;
        const raw = poolString(strings, buffer.readUInt32LE(attr + 8));
        const value = readResValue(buffer, attr + 12);
        attrs[attrName] = {raw, type: value.type, data: value.data, string: raw};
      }
      elements.push({name, attrs});
    } else if (chunk.type !== RES_XML_RESOURCE_MAP && chunk.size === 0) {
      break;
    }
    offset += chunk.size;
  }
  return elements;
}

function parseResourceTable(buffer) {
  const root = readChunk(buffer, 0);
  if (!root || root.type !== RES_TABLE) return {strings: [], values: new Map()};

  const values = new Map();
  let strings = [];
  let offset = root.offset + root.headerSize;

  while (offset < root.offset + root.size) {
    const chunk = readChunk(buffer, offset);
    if (!chunk) break;
    if (chunk.type === RES_STRING_POOL) {
      strings = parseStringPool(buffer, chunk);
    } else if (chunk.type === RES_TABLE_PACKAGE) {
      parsePackage(buffer, chunk, strings, values);
    }
    offset += chunk.size;
  }
  return {strings, values};
}

function parsePackage(buffer, pkgChunk, globalStrings, values) {
  const start = pkgChunk.offset;
  const packageId = buffer.readUInt32LE(start + 8);
  const typeStringsOffset = buffer.readUInt32LE(start + 8 + 4 + 256);
  const keyStringsOffset = buffer.readUInt32LE(start + 8 + 4 + 256 + 4 + 4);
  const typePool = typeStringsOffset ? parseStringPool(buffer, readChunk(buffer, start + typeStringsOffset)) : [];
  const keyPool = keyStringsOffset ? parseStringPool(buffer, readChunk(buffer, start + keyStringsOffset)) : [];

  let offset = start + pkgChunk.headerSize;
  const end = start + pkgChunk.size;
  while (offset < end) {
    const chunk = readChunk(buffer, offset);
    if (!chunk) break;
    if (chunk.type === RES_STRING_POOL) {
      // type / key pools already parsed via offsets
    } else if (chunk.type === RES_TABLE_TYPE) {
      parseTypeChunk(buffer, chunk, packageId, typePool, keyPool, globalStrings, values);
    } else if (chunk.type !== RES_TABLE_TYPE_SPEC && chunk.size < 8) {
      break;
    }
    offset += chunk.size;
  }
}

function parseTypeChunk(buffer, chunk, packageId, typePool, keyPool, globalStrings, values) {
  const start = chunk.offset;
  const typeId = buffer[start + 8];
  const entryCount = buffer.readUInt32LE(start + 12);
  const entriesStart = buffer.readUInt32LE(start + 16);
  const configSize = buffer.readUInt32LE(start + 20);
  const density = configSize >= 16 ? buffer.readUInt16LE(start + 20 + 14) : 0;
  const typeName = typePool[typeId - 1] || '';

  for (let i = 0; i < entryCount; i++) {
    const rel = buffer.readUInt32LE(start + chunk.headerSize + i * 4);
    if (rel === NO_ENTRY) continue;
    const entryOffset = start + entriesStart + rel;
    if (entryOffset + 8 > buffer.length) continue;

    const sizeOrKey = buffer.readUInt16LE(entryOffset);
    const flags = buffer.readUInt16LE(entryOffset + 2);
    let keyIndex;
    let value;
    if (flags & FLAG_COMPACT) {
      keyIndex = sizeOrKey;
      value = {type: (flags >> 8) & 0xff, data: buffer.readUInt32LE(entryOffset + 4)};
    } else {
      keyIndex = buffer.readUInt32LE(entryOffset + 4);
      if (flags & FLAG_COMPLEX) continue;
      value = readResValue(buffer, entryOffset + sizeOrKey);
    }

    const resId = ((packageId & 0xff) << 24) | ((typeId & 0xff) << 16) | (i & 0xffff);
    const decoded = decodeTableValue(value, globalStrings);
    if (!decoded) continue;
    if (!values.has(resId)) values.set(resId, []);
    values.get(resId).push({
      density,
      typeName,
      keyName: poolString(keyPool, keyIndex),
      ...decoded
    });
  }
}

function decodeTableValue(value, strings) {
  if (!value) return null;
  if (value.type === TYPE_STRING) {
    return {kind: 'string', text: poolString(strings, value.data), resId: 0};
  }
  if (value.type === TYPE_REFERENCE || value.type === TYPE_DYNAMIC_REFERENCE || value.type === TYPE_ATTRIBUTE) {
    return {kind: 'ref', text: '', resId: value.data};
  }
  if (value.type === TYPE_INT_DEC || value.type === TYPE_INT_HEX) {
    return {kind: 'int', text: String(value.data), resId: 0};
  }
  if (value.type === TYPE_INT_BOOLEAN) {
    return {kind: 'int', text: value.data ? 'true' : 'false', resId: 0};
  }
  return null;
}

function collectResolved(table, resId, seen = new Set()) {
  if (!resId || seen.has(resId)) return [];
  seen.add(resId);
  const entries = table.values.get(resId) || [];
  const out = [];
  for (const entry of entries) {
    if (entry.kind === 'ref' && entry.resId) {
      out.push(...collectResolved(table, entry.resId, seen));
    } else {
      out.push(entry);
    }
  }
  return out;
}

function resolveString(table, attr) {
  if (!attr) return '';
  if (attr.type === TYPE_STRING) return attr.string || attr.raw || '';
  if (attr.type === TYPE_INT_DEC || attr.type === TYPE_INT_HEX) return String(attr.data);
  if (attr.type === TYPE_INT_BOOLEAN) return attr.data ? 'true' : 'false';
  if (attr.type === TYPE_REFERENCE || attr.type === TYPE_DYNAMIC_REFERENCE) {
    const resolved = collectResolved(table, attr.data);
    const text = resolved.find(item => item.kind === 'string' && item.text);
    return text ? text.text : '';
  }
  return attr.raw || '';
}

function resolveInt(attr) {
  if (!attr) return '';
  if (attr.type === TYPE_STRING) return attr.string || attr.raw || '';
  return String(attr.data);
}

function densityFromPath(entryName) {
  const match = /-(xxxhdpi|xxhdpi|xhdpi|hdpi|mdpi|ldpi)/i.exec(entryName);
  return match ? DENSITY_RANK[match[1].toLowerCase()] || 0 : 0;
}

function pickBestImage(candidates) {
  const images = candidates.filter(item => item.text && IMAGE_EXT.test(item.text));
  if (!images.length) return '';
  images.sort((a, b) => (b.density || densityFromPath(b.text)) - (a.density || densityFromPath(a.text)));
  return images[0].text.replace(/^\/*/, '');
}

function resolveIconPath(table, attr, zip, xmlBuffer) {
  if (!attr) return findFallbackIcon(zip);
  if (attr.type === TYPE_STRING && IMAGE_EXT.test(attr.string || attr.raw || '')) {
    return (attr.string || attr.raw).replace(/^\/*/, '');
  }

  const resId = attr.type === TYPE_REFERENCE || attr.type === TYPE_DYNAMIC_REFERENCE ? attr.data : 0;
  if (resId) {
    const resolved = collectResolved(table, resId);
    const image = pickBestImage(resolved);
    if (image && zipHas(zip, image)) return image;

    const xmlPath = resolved.find(item => item.text && /\.xml$/i.test(item.text));
    if (xmlPath) {
      const nested = readZipEntry(zip, xmlPath.text.replace(/^\/*/, ''));
      if (nested) {
        const nestedIcon = iconFromDrawableXml(nested, table, zip);
        if (nestedIcon) return nestedIcon;
      }
    }

    const keyName = (resolved[0] && resolved[0].keyName) || '';
    if (keyName) {
      const byName = findIconByName(zip, keyName);
      if (byName) return byName;
    }
  }

  if (xmlBuffer) {
    const nestedIcon = iconFromDrawableXml(xmlBuffer, table, zip);
    if (nestedIcon) return nestedIcon;
  }
  return findFallbackIcon(zip);
}

function iconFromDrawableXml(buffer, table, zip) {
  try {
    const elements = parseBinaryXml(buffer);
    for (const element of elements) {
      const drawable = element.attrs.drawable || element.attrs.foreground || element.attrs.src;
      if (!drawable) continue;
      if (drawable.type === TYPE_STRING && IMAGE_EXT.test(drawable.string || '')) {
        return drawable.string.replace(/^\/*/, '');
      }
      if (drawable.data) {
        const image = pickBestImage(collectResolved(table, drawable.data));
        if (image && zipHas(zip, image)) return image;
      }
    }
  } catch (error) {
    return '';
  }
  return '';
}

function zipEntries(zip) {
  return zip.getEntries().map(entry => entry.entryName.replace(/\\/g, '/'));
}

function zipHas(zip, name) {
  return zip.getEntry(name) || zip.getEntry(name.replace(/^\//, ''));
}

function readZipEntry(zip, name) {
  const entry = zip.getEntry(name) || zip.getEntry(name.replace(/^\//, ''));
  return entry ? entry.getData() : null;
}

function findIconByName(zip, keyName) {
  const names = zipEntries(zip).filter(name =>
    IMAGE_EXT.test(name) && name.includes(keyName) && /\/(mipmap|drawable)/i.test(name)
  );
  names.sort((a, b) => densityFromPath(b) - densityFromPath(a));
  return names[0] || '';
}

function findFallbackIcon(zip) {
  const names = zipEntries(zip).filter(name =>
    IMAGE_EXT.test(name) && /\/(mipmap|drawable)[^/]*\/ic_launcher/i.test(name)
  );
  names.sort((a, b) => densityFromPath(b) - densityFromPath(a));
  if (names[0]) return names[0];
  const any = zipEntries(zip).filter(name =>
    IMAGE_EXT.test(name) && /\/(mipmap|drawable)/i.test(name) && /icon/i.test(name)
  );
  any.sort((a, b) => densityFromPath(b) - densityFromPath(a));
  return any[0] || '';
}

// 原生库放在 lib/<abi>/ 下，目录名就是支持的 CPU 架构
function collectAbis(zip) {
  const found = new Set();
  for (const name of zipEntries(zip)) {
    const match = /^lib\/([^/]+)\/.+/.exec(name);
    if (match) found.add(match[1]);
  }
  const rank = abi => {
    const index = ABI_ORDER.indexOf(abi);
    return index === -1 ? ABI_ORDER.length : index;
  };
  return [...found].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

function collectApkAbis(apkPath) {
  try {
    return collectAbis(new AdmZip(apkPath));
  } catch (error) {
    return [];
  }
}

function parseApkPackage(apkPath) {
  const info = {
    packageName: '',
    versionName: '',
    versionCode: '',
    sdkVersion: '',
    targetSdkVersion: '',
    appName: '',
    permissions: [],
    abis: [],
    iconPath: ''
  };

  const zip = new AdmZip(apkPath);
  const manifest = readZipEntry(zip, 'AndroidManifest.xml');
  if (!manifest) return info;

  const arsc = readZipEntry(zip, 'resources.arsc');
  const table = arsc ? parseResourceTable(arsc) : {strings: [], values: new Map()};
  const elements = parseBinaryXml(manifest);

  for (const element of elements) {
    const attrs = element.attrs;
    if (element.name === 'manifest') {
      info.packageName = resolveString(table, attrs.package) || info.packageName;
      info.versionName = resolveString(table, attrs.versionName) || info.versionName;
      info.versionCode = resolveInt(attrs.versionCode) || info.versionCode;
    } else if (element.name === 'uses-sdk') {
      info.sdkVersion = resolveInt(attrs.minSdkVersion) || info.sdkVersion;
      info.targetSdkVersion = resolveInt(attrs.targetSdkVersion) || info.targetSdkVersion;
    } else if (element.name === 'uses-permission' || element.name === 'uses-permission-sdk-23') {
      const permission = resolveString(table, attrs.name);
      if (permission && !info.permissions.includes(permission)) info.permissions.push(permission);
    } else if (element.name === 'application') {
      info.appName = resolveString(table, attrs.label) || info.appName;
      info.iconPath = resolveIconPath(table, attrs.icon, zip);
    }
  }

  info.abis = collectAbis(zip);
  if (!info.iconPath) info.iconPath = findFallbackIcon(zip);
  if (!info.appName) info.appName = info.packageName;
  return info;
}

function readIconBytes(apkPath, iconPath) {
  if (!iconPath) return null;
  const zip = new AdmZip(apkPath);
  const data = readZipEntry(zip, iconPath);
  return data && data.length ? {data, iconPath} : null;
}

module.exports = {
  parseApkPackage,
  collectApkAbis,
  readIconBytes
};

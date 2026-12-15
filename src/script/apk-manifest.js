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
const TYPE_FLAG_SPARSE = 0x01;
const TYPE_FLAG_OFFSET16 = 0x02;
const NO_ENTRY = 0xffffffff;
const NO_ENTRY_16 = 0xffff;

const DENSITY_ANY = 0xfffe;
const DENSITY_NONE = 0xffff;

const TYPE_REFERENCE = 0x01;
const TYPE_ATTRIBUTE = 0x02;
const TYPE_STRING = 0x03;
const TYPE_DYNAMIC_REFERENCE = 0x07;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;
const TYPE_INT_BOOLEAN = 0x12;

const ANDROID_NS = 'http://schemas.android.com/apk/res/android';
const ANDROID_ATTR_ID_MAP = {
  0x01010001: 'label',
  0x01010002: 'icon',
  0x01010003: 'name',
  0x01010119: 'src',
  0x01010199: 'drawable',
  0x0101020c: 'minSdkVersion',
  0x0101021b: 'versionCode',
  0x0101021c: 'versionName',
  0x01010270: 'targetSdkVersion',
  0x0101052c: 'roundIcon',
  0x01010576: 'versionCodeMajor'
};

const IMAGE_EXT = /\.(png|jpg|jpeg|webp|gif|bmp)$/i;
const DENSITY_RANK = {xxxhdpi: 640, xxhdpi: 480, xhdpi: 320, hdpi: 240, mdpi: 160, ldpi: 120};
// 展示顺序：64 位在前，同位宽按常见程度排
const ABI_ORDER = ['arm64-v8a', 'armeabi-v7a', 'armeabi', 'x86_64', 'x86', 'riscv64', 'mips64', 'mips'];

function readChunk(buffer, offset) {
  if (!buffer || offset < 0 || offset + 8 > buffer.length) return null;
  const type = buffer.readUInt16LE(offset);
  const headerSize = buffer.readUInt16LE(offset + 2);
  const size = buffer.readUInt32LE(offset + 4);
  if (headerSize < 8 || size < 8 || headerSize > size || offset + size > buffer.length) return null;
  return {type, headerSize, size, offset};
}

function decodeLength8(buffer, offset, end) {
  if (offset >= end) return null;
  let length = buffer[offset++];
  if (length & 0x80) {
    if (offset >= end) return null;
    length = ((length & 0x7f) << 8) | buffer[offset++];
  }
  return {length, offset};
}

function decodeLength16(buffer, offset, end) {
  if (offset + 2 > end) return null;
  let length = buffer.readUInt16LE(offset);
  offset += 2;
  if (length & 0x8000) {
    if (offset + 2 > end) return null;
    length = ((length & 0x7fff) << 16) | buffer.readUInt16LE(offset);
    offset += 2;
  }
  return {length, offset};
}

function parseStringPool(buffer, chunk) {
  if (!chunk || chunk.headerSize < 28 || chunk.offset + 28 > buffer.length) return [];
  const start = chunk.offset;
  const end = Math.min(start + chunk.size, buffer.length);
  const stringCount = buffer.readUInt32LE(start + 8);
  const flags = buffer.readUInt32LE(start + 16);
  const stringsStart = buffer.readUInt32LE(start + 20);
  const utf8 = (flags & FLAG_UTF8) !== 0;
  const offsetsStart = start + chunk.headerSize;
  const maxEntries = Math.floor(Math.max(0, end - offsetsStart) / 4);
  const count = Math.min(stringCount, maxEntries);
  const strings = new Array(count);

  for (let i = 0; i < count; i++) {
    const stringOffset = start + stringsStart + buffer.readUInt32LE(offsetsStart + i * 4);
    if (stringOffset < start || stringOffset >= end) {
      strings[i] = '';
      continue;
    }
    if (utf8) {
      const chars = decodeLength8(buffer, stringOffset, end);
      if (!chars || chars.offset >= end) {
        strings[i] = '';
        continue;
      }
      const bytes = decodeLength8(buffer, chars.offset, end);
      if (!bytes) {
        strings[i] = '';
        continue;
      }
      strings[i] = buffer.toString('utf8', bytes.offset, Math.min(bytes.offset + bytes.length, end));
    } else {
      const chars = decodeLength16(buffer, stringOffset, end);
      if (!chars) {
        strings[i] = '';
        continue;
      }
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

function parseResourceMap(buffer, chunk) {
  const start = chunk.offset + chunk.headerSize;
  const end = Math.min(chunk.offset + chunk.size, buffer.length);
  const count = Math.floor(Math.max(0, end - start) / 4);
  const map = new Array(count);
  for (let i = 0; i < count; i++) {
    map[i] = buffer.readUInt32LE(start + i * 4);
  }
  return map;
}

function parseBinaryXml(buffer) {
  const root = readChunk(buffer, 0);
  if (!root || (root.type !== RES_XML && root.type !== 0x0000)) return [];

  let strings = [];
  let resourceMap = [];
  const elements = [];
  let offset = root.offset + root.headerSize;
  const rootEnd = root.offset + root.size;

  while (offset < rootEnd) {
    const chunk = readChunk(buffer, offset);
    if (!chunk || chunk.offset + chunk.size > rootEnd) break;
    const chunkEnd = chunk.offset + chunk.size;

    if (chunk.type === RES_STRING_POOL) {
      strings = parseStringPool(buffer, chunk);
    } else if (chunk.type === RES_XML_RESOURCE_MAP) {
      resourceMap = parseResourceMap(buffer, chunk);
    } else if (chunk.type === RES_XML_START_ELEMENT) {
      const ext = chunk.offset + chunk.headerSize;
      if (ext + 14 > chunkEnd) {
        offset += chunk.size;
        continue;
      }
      const name = poolString(strings, buffer.readUInt32LE(ext + 4));
      const attributeStart = buffer.readUInt16LE(ext + 8);
      const attributeSize = buffer.readUInt16LE(ext + 10);
      const attributeCount = buffer.readUInt16LE(ext + 12);
      const attrs = {};
      if (attributeSize >= 20) {
        for (let i = 0; i < attributeCount; i++) {
          const attr = ext + attributeStart + i * attributeSize;
          if (attr < ext || attr + 20 > chunkEnd) break;
          const nsIndex = buffer.readUInt32LE(attr);
          const nameIndex = buffer.readUInt32LE(attr + 4);
          const ns = poolString(strings, nsIndex);
          const resIdAttr = nameIndex < resourceMap.length ? resourceMap[nameIndex] : 0;
          let attrName = poolString(strings, nameIndex);
          if (!attrName && resIdAttr && ANDROID_ATTR_ID_MAP[resIdAttr]) {
            attrName = ANDROID_ATTR_ID_MAP[resIdAttr];
          }
          if (!attrName) continue;

          const raw = poolString(strings, buffer.readUInt32LE(attr + 8));
          const value = readResValue(buffer, attr + 12);
          const strValue = value.type === TYPE_STRING
            ? (poolString(strings, value.data) || raw)
            : raw;
          const isAndroidNs = ns === ANDROID_NS
            || (resIdAttr >= 0x01010000 && resIdAttr <= 0x0101ffff);

          // 避免其他命名空间的同名属性覆盖 android:* 或无命名空间的 package 属性
          const existing = attrs[attrName];
          if (existing) {
            if (existing.isAndroidNs && !isAndroidNs) continue;
            if (!existing.ns && ns && !isAndroidNs) continue;
          }
          attrs[attrName] = {
            ns,
            isAndroidNs,
            raw,
            type: value.type,
            data: value.data,
            string: strValue
          };
        }
      }
      elements.push({name, attrs});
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
  const rootEnd = root.offset + root.size;

  while (offset < rootEnd) {
    const chunk = readChunk(buffer, offset);
    if (!chunk || chunk.offset + chunk.size > rootEnd) break;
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
  const end = start + pkgChunk.size;
  if (start + 284 > end) return;

  const packageId = buffer.readUInt32LE(start + 8);
  const typeStringsOffset = buffer.readUInt32LE(start + 8 + 4 + 256);
  const keyStringsOffset = buffer.readUInt32LE(start + 8 + 4 + 256 + 4 + 4);
  const typeIdOffset = pkgChunk.headerSize >= 288 && start + 288 <= end
    ? buffer.readUInt32LE(start + 284)
    : 0;
  const typePool = typeStringsOffset && start + typeStringsOffset < end
    ? parseStringPool(buffer, readChunk(buffer, start + typeStringsOffset))
    : [];
  const keyPool = keyStringsOffset && start + keyStringsOffset < end
    ? parseStringPool(buffer, readChunk(buffer, start + keyStringsOffset))
    : [];

  let offset = start + pkgChunk.headerSize;
  while (offset < end) {
    const chunk = readChunk(buffer, offset);
    if (!chunk || chunk.offset + chunk.size > end) break;
    if (chunk.type === RES_STRING_POOL) {
      // type / key pools already parsed via offsets
    } else if (chunk.type === RES_TABLE_TYPE) {
      parseTypeChunk(buffer, chunk, packageId, typePool, keyPool, globalStrings, values, typeIdOffset);
    } else if (chunk.type !== RES_TABLE_TYPE_SPEC && chunk.size < 8) {
      break;
    }
    offset += chunk.size;
  }
}

function parseTypeChunk(buffer, chunk, packageId, typePool, keyPool, globalStrings, values, typeIdOffset = 0) {
  const start = chunk.offset;
  const chunkEnd = start + chunk.size;
  if (start + 24 > chunkEnd) return;

  const typeId = buffer[start + 8];
  const typeFlags = buffer[start + 9];
  const isSparse = (typeFlags & TYPE_FLAG_SPARSE) !== 0;
  const isOffset16 = !isSparse && (typeFlags & TYPE_FLAG_OFFSET16) !== 0;

  const entryCount = buffer.readUInt32LE(start + 12);
  const entriesStart = buffer.readUInt32LE(start + 16);
  const configSize = buffer.readUInt32LE(start + 20);

  let isDefaultLocale = true;
  if (configSize >= 12 && start + 20 + 12 <= chunkEnd) {
    const lang0 = buffer[start + 20 + 8];
    const lang1 = buffer[start + 20 + 9];
    const country0 = buffer[start + 20 + 10];
    const country1 = buffer[start + 20 + 11];
    isDefaultLocale = lang0 === 0 && lang1 === 0 && country0 === 0 && country1 === 0;
  }

  let rawDensity = 0;
  if (configSize >= 16 && start + 20 + 16 <= chunkEnd) {
    rawDensity = buffer.readUInt16LE(start + 20 + 14);
  }
  const density = (rawDensity === DENSITY_ANY || rawDensity === DENSITY_NONE) ? 0 : rawDensity;
  const typeName = typePool[typeId - 1 - typeIdOffset] || typePool[typeId - 1] || '';

  const offsetTableStart = start + chunk.headerSize;
  const entriesBase = start + entriesStart;
  if (entriesBase > chunkEnd) return;

  for (let i = 0; i < entryCount; i++) {
    let entryId;
    let rel;
    if (isSparse) {
      const pos = offsetTableStart + i * 4;
      if (pos + 4 > chunkEnd) break;
      entryId = buffer.readUInt16LE(pos);
      const rel16 = buffer.readUInt16LE(pos + 2);
      if (rel16 === NO_ENTRY_16) continue;
      rel = rel16 * 4;
    } else if (isOffset16) {
      const pos = offsetTableStart + i * 2;
      if (pos + 2 > chunkEnd) break;
      entryId = i;
      const rel16 = buffer.readUInt16LE(pos);
      if (rel16 === NO_ENTRY_16) continue;
      rel = rel16 * 4;
    } else {
      const pos = offsetTableStart + i * 4;
      if (pos + 4 > chunkEnd) break;
      entryId = i;
      rel = buffer.readUInt32LE(pos);
      if (rel === NO_ENTRY) continue;
    }

    const entryOffset = entriesBase + rel;
    if (entryOffset < entriesBase || entryOffset + 8 > chunkEnd) continue;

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
      if (sizeOrKey < 8 || entryOffset + sizeOrKey + 8 > chunkEnd) continue;
      value = readResValue(buffer, entryOffset + sizeOrKey);
    }

    const resId = (((packageId & 0xff) << 24) | ((typeId & 0xff) << 16) | (entryId & 0xffff)) >>> 0;
    const decoded = decodeTableValue(value, globalStrings);
    if (!decoded) continue;
    if (!values.has(resId)) values.set(resId, []);
    values.get(resId).push({
      density,
      rawDensity,
      isDefaultLocale,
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
  const key = resId >>> 0;
  if (!key || seen.has(key)) return [];
  seen.add(key);
  const entries = table.values.get(key) || [];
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
    const defaultText = resolved.find(item => item.kind === 'string' && item.text && item.isDefaultLocale);
    if (defaultText) return defaultText.text;
    const anyText = resolved.find(item => item.kind === 'string' && item.text);
    return anyText ? anyText.text : '';
  }
  return attr.raw || '';
}

function resolveInt(table, attr) {
  if (!attr) return '';
  if (attr.type === TYPE_STRING) return attr.string || attr.raw || '';
  if (attr.type === TYPE_REFERENCE || attr.type === TYPE_DYNAMIC_REFERENCE) {
    const resolved = collectResolved(table, attr.data);
    const preferred = resolved.find(item => (item.kind === 'int' || item.kind === 'string') && item.text && item.isDefaultLocale)
      || resolved.find(item => (item.kind === 'int' || item.kind === 'string') && item.text);
    return preferred ? preferred.text : '';
  }
  return String(attr.data);
}

function combineVersionCode(minorText, majorText) {
  if (!minorText) return '';
  if (!majorText || !/^\d+$/.test(minorText) || !/^\d+$/.test(majorText)) return minorText;
  const major = BigInt(majorText);
  if (major === 0n) return minorText;
  const minor = BigInt(Number(minorText) >>> 0);
  return ((major << 32n) | minor).toString();
}

function densityFromPath(entryName) {
  const match = /-(xxxhdpi|xxhdpi|xhdpi|hdpi|mdpi|ldpi)/i.exec(entryName);
  return match ? DENSITY_RANK[match[1].toLowerCase()] || 0 : 0;
}

function toZipList(zips) {
  if (!zips) return [];
  return Array.isArray(zips) ? zips.filter(Boolean) : [zips];
}

function zipEntries(zip) {
  return zip.getEntries().map(entry => entry.entryName.replace(/\\/g, '/'));
}

function allZipEntries(zips) {
  const list = toZipList(zips);
  const seen = new Set();
  const names = [];
  for (const zip of list) {
    for (const name of zipEntries(zip)) {
      if (!seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
    }
  }
  return names;
}

function findEntryInZips(zips, name) {
  if (!name) return null;
  const normalized = name.replace(/^\/*/, '');
  for (const zip of toZipList(zips)) {
    const entry = zip.getEntry(name) || zip.getEntry(normalized);
    if (entry) return {zip, entry, name: normalized};
  }
  return null;
}

function zipHas(zips, name) {
  return Boolean(findEntryInZips(zips, name));
}

function readZipEntry(zips, name) {
  const hit = findEntryInZips(zips, name);
  return hit ? hit.entry.getData() : null;
}

function isImageMagic(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return false;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true; // PNG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true; // JPEG
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return true; // WebP
  if (buf.toString('ascii', 0, 4) === 'GIF8') return true; // GIF
  if (buf[0] === 0x42 && buf[1] === 0x4d) return true; // BMP
  return false;
}

function pickBestImage(candidates, zips) {
  const zipList = toZipList(zips);
  let images = candidates.filter(item => item.text && IMAGE_EXT.test(item.text));
  if (!images.length && zipList.length) {
    // 兼容 MT_Protector / AndResGuard 等将图片混淆为无扩展名路径的 APK
    images = candidates.filter(item => {
      if (!item.text || /\.xml$/i.test(item.text)) return false;
      const entryName = item.text.replace(/^\/*/, '');
      const data = readZipEntry(zipList, entryName);
      return isImageMagic(data);
    });
  }
  if (!images.length) return '';
  const filtered = zipList.length
    ? images.filter(item => zipHas(zipList, item.text.replace(/^\/*/, '')))
    : images;
  const pool = filtered.length ? filtered : images;
  pool.sort((a, b) => (b.density || densityFromPath(b.text)) - (a.density || densityFromPath(a.text)));
  return pool[0].text.replace(/^\/*/, '');
}

function drawableElementPriority(element) {
  const name = String(element && element.name || '').toLowerCase();
  if (name === 'foreground' || name === 'bitmap') return 0;
  if (name === 'background' || name === 'monochrome') return 2;
  return 1;
}

function resolveIconPath(table, attr, zips) {
  const zipList = toZipList(zips);
  if (!attr) return '';
  if (attr.type === TYPE_STRING && IMAGE_EXT.test(attr.string || attr.raw || '')) {
    const direct = (attr.string || attr.raw).replace(/^\/*/, '');
    if (zipHas(zipList, direct)) return direct;
  }

  const resId = attr.type === TYPE_REFERENCE || attr.type === TYPE_DYNAMIC_REFERENCE ? attr.data : 0;
  if (resId) {
    const resolved = collectResolved(table, resId);
    const image = pickBestImage(resolved, zipList);
    if (image && zipHas(zipList, image)) return image;

    const xmlEntries = resolved.filter(item => item.text && /\.xml$/i.test(item.text));
    const seenXml = new Set();
    for (const xmlItem of xmlEntries) {
      const xmlName = xmlItem.text.replace(/^\/*/, '');
      if (seenXml.has(xmlName)) continue;
      seenXml.add(xmlName);
      const nested = readZipEntry(zipList, xmlName);
      if (nested) {
        const nestedIcon = iconFromDrawableXml(nested, table, zipList, 0, seenXml);
        if (nestedIcon) return nestedIcon;
      }
    }

    const keyName = (resolved[0] && resolved[0].keyName) || '';
    if (keyName) {
      const byName = findIconByName(zipList, keyName);
      if (byName) return byName;
    }
  }

  return '';
}

function iconFromDrawableXml(buffer, table, zips, depth = 0, seenXml = new Set()) {
  if (depth > 4) return '';
  const zipList = toZipList(zips);
  try {
    const elements = parseBinaryXml(buffer);
    const ordered = elements
      .map((element, index) => ({element, index, priority: drawableElementPriority(element)}))
      .sort((a, b) => a.priority - b.priority || a.index - b.index);

    for (const {element} of ordered) {
      const drawable = element.attrs.drawable || element.attrs.foreground || element.attrs.src;
      if (!drawable) continue;
      if (drawable.type === TYPE_STRING && IMAGE_EXT.test(drawable.string || '')) {
        const direct = drawable.string.replace(/^\/*/, '');
        if (zipHas(zipList, direct)) return direct;
      }
      if ((drawable.type === TYPE_REFERENCE || drawable.type === TYPE_DYNAMIC_REFERENCE) && drawable.data) {
        const resolved = collectResolved(table, drawable.data);
        const image = pickBestImage(resolved, zipList);
        if (image && zipHas(zipList, image)) return image;

        if (depth < 4) {
          for (const xmlItem of resolved) {
            if (!xmlItem.text || !/\.xml$/i.test(xmlItem.text)) continue;
            const xmlName = xmlItem.text.replace(/^\/*/, '');
            if (seenXml.has(xmlName)) continue;
            seenXml.add(xmlName);
            const nested = readZipEntry(zipList, xmlName);
            if (!nested) continue;
            const nestedIcon = iconFromDrawableXml(nested, table, zipList, depth + 1, seenXml);
            if (nestedIcon) return nestedIcon;
          }
        }
      }
    }
  } catch (error) {
    return '';
  }
  return '';
}

function iconNameQuality(entryName, keyName = '') {
  const base = entryName.split('/').pop().replace(/\.[^.]+$/, '').toLowerCase();
  if (/(?:^|[_-])(background|monochrome)(?:$|[_-])/.test(base)) return 0;
  if (keyName && base === keyName.toLowerCase()) return 4;
  if (/^ic_launcher(?:_round)?$/.test(base)) return 4;
  if (/(?:^|[_-])foreground(?:$|[_-])/.test(base)) return 2;
  return 3;
}

function findIconByName(zips, keyName) {
  const lowerKey = String(keyName || '').toLowerCase();
  const names = allZipEntries(zips).filter(name =>
    IMAGE_EXT.test(name) && name.toLowerCase().includes(lowerKey) && /\/(mipmap|drawable)/i.test(name)
  );
  names.sort((a, b) =>
    iconNameQuality(b, keyName) - iconNameQuality(a, keyName)
    || densityFromPath(b) - densityFromPath(a)
  );
  return names[0] || '';
}

function findFallbackIcon(zips) {
  const entries = allZipEntries(zips);
  const names = entries.filter(name =>
    IMAGE_EXT.test(name) && /\/(mipmap|drawable)[^/]*\/ic_launcher/i.test(name)
  );
  names.sort((a, b) =>
    iconNameQuality(b) - iconNameQuality(a)
    || densityFromPath(b) - densityFromPath(a)
  );
  if (names[0]) return names[0];
  const any = entries.filter(name =>
    IMAGE_EXT.test(name) && /\/(mipmap|drawable)/i.test(name) && /icon/i.test(name)
  );
  any.sort((a, b) =>
    iconNameQuality(b) - iconNameQuality(a)
    || densityFromPath(b) - densityFromPath(a)
  );
  return any[0] || '';
}

function sortAbis(abis) {
  const rank = abi => {
    const index = ABI_ORDER.indexOf(abi);
    return index === -1 ? ABI_ORDER.length : index;
  };
  return [...new Set(abis)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

// 原生库放在 lib/<abi>/ 下，目录名就是支持的 CPU 架构
function collectAbis(zip) {
  const found = new Set();
  for (const name of zipEntries(zip)) {
    const match = /^lib\/([^/]+)\/.+/.exec(name);
    if (match) found.add(match[1]);
  }
  return sortAbis(found);
}

function collectApkAbis(apkPath) {
  try {
    return collectAbis(new AdmZip(apkPath));
  } catch (error) {
    return [];
  }
}

function parseApkPackage(apkPathOrZip, options = {}) {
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

  const zip = typeof apkPathOrZip === 'string' ? new AdmZip(apkPathOrZip) : apkPathOrZip;
  const allZips = [zip, ...(Array.isArray(options.extraZips) ? options.extraZips : [])].filter(Boolean);

  info.abis = collectAbis(zip);
  const manifest = readZipEntry(zip, 'AndroidManifest.xml');
  if (!manifest) return info;

  const arsc = readZipEntry(zip, 'resources.arsc');
  const table = arsc ? parseResourceTable(arsc) : {strings: [], values: new Map()};
  const elements = parseBinaryXml(manifest);

  let versionCodeMinor = '';
  let versionCodeMajor = '';
  let iconAttr = null;
  let roundIconAttr = null;

  for (const element of elements) {
    const attrs = element.attrs;
    if (element.name === 'manifest') {
      info.packageName = resolveString(table, attrs.package) || info.packageName;
      info.versionName = resolveString(table, attrs.versionName) || info.versionName;
      versionCodeMinor = resolveInt(table, attrs.versionCode) || versionCodeMinor;
      versionCodeMajor = resolveInt(table, attrs.versionCodeMajor) || versionCodeMajor;
    } else if (element.name === 'uses-sdk') {
      info.sdkVersion = resolveInt(table, attrs.minSdkVersion) || info.sdkVersion;
      info.targetSdkVersion = resolveInt(table, attrs.targetSdkVersion) || info.targetSdkVersion;
    } else if (element.name === 'uses-permission' || element.name === 'uses-permission-sdk-23') {
      const permission = resolveString(table, attrs.name);
      if (permission && !info.permissions.includes(permission)) info.permissions.push(permission);
    } else if (element.name === 'application') {
      info.appName = resolveString(table, attrs.label) || info.appName;
      if (attrs.icon && !iconAttr) iconAttr = attrs.icon;
      if (attrs.roundIcon && !roundIconAttr) roundIconAttr = attrs.roundIcon;
    }
  }

  info.versionCode = combineVersionCode(versionCodeMinor, versionCodeMajor);
  info.iconPath = resolveIconPath(table, iconAttr, allZips)
    || resolveIconPath(table, roundIconAttr, allZips)
    || findFallbackIcon(allZips);
  if (!info.appName) info.appName = info.packageName;
  return info;
}

function readIconBytesFromZips(zips, iconPath) {
  if (!iconPath) return null;
  const data = readZipEntry(zips, iconPath);
  return data && data.length ? {data, iconPath} : null;
}

function readIconBytes(apkPathOrZip, iconPath, extraZips = []) {
  if (!iconPath) return null;
  const zip = typeof apkPathOrZip === 'string' ? new AdmZip(apkPathOrZip) : apkPathOrZip;
  return readIconBytesFromZips([zip, ...extraZips], iconPath);
}

module.exports = {
  parseApkPackage,
  parseBinaryXml,
  parseResourceTable,
  collectAbis,
  collectApkAbis,
  sortAbis,
  readIconBytes,
  readIconBytesFromZips
};

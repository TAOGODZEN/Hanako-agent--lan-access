// 零依赖纯 JS QRCode SVG 生成器（ISO/IEC 18004，Byte 模式，纠错级别 M，支持 Version 1-10）
// 跨平台兼容 Windows / macOS，无任何原生依赖。

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < ecLen - 1; j++) {
      rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], factor);
    }
    rem[ecLen - 1] = gfMul(gen[ecLen], factor);
  }
  return rem;
}

// Version 1..10，纠错级别 M 的容量与分块表
// [version, totalCodewords, ecPerBlock, blocks: [[count, dataPerBlock], ...], alignPositions]
const VERSION_TABLE_M = [
  null,
  [1, 26, 10, [[1, 16]], []],
  [2, 44, 16, [[1, 28]], [6, 18]],
  [3, 70, 26, [[1, 44]], [6, 22]],
  [4, 100, 18, [[2, 32]], [6, 26]],
  [5, 134, 24, [[2, 43]], [6, 30]],
  [6, 172, 16, [[4, 27]], [6, 34]],
  [7, 196, 18, [[4, 31]], [6, 22, 38]],
  [8, 242, 22, [[2, 38], [2, 39]], [6, 24, 42]],
  [9, 292, 22, [[3, 36], [2, 37]], [6, 26, 46]],
  [10, 346, 26, [[4, 43], [1, 44]], [6, 28, 50]],
];

function selectVersion(byteLen) {
  for (let v = 1; v < VERSION_TABLE_M.length; v++) {
    const [, , , blocks] = VERSION_TABLE_M[v];
    const dataCap = blocks.reduce((sum, [cnt, cw]) => sum + cnt * cw, 0);
    const countBits = v <= 9 ? 8 : 16;
    const neededBytes = Math.ceil((4 + countBits + byteLen * 8) / 8);
    if (neededBytes <= dataCap) return v;
  }
  throw new Error("QR payload too long (max ~213 bytes)");
}

function encodeDataCodewords(bytes, version) {
  const [, , , blocks] = VERSION_TABLE_M[version];
  const dataCap = blocks.reduce((sum, [cnt, cw]) => sum + cnt * cw, 0);
  const countBits = version <= 9 ? 8 : 16;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Byte mode indicator (0100)
  pushBits(0b0100, 4);
  pushBits(bytes.length, countBits);
  for (const b of bytes) pushBits(b, 8);

  // Terminator
  const maxBits = dataCap * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    codewords.push(byte);
  }
  const padBytes = [0xec, 0x11];
  let p = 0;
  while (codewords.length < dataCap) {
    codewords.push(padBytes[p % 2]);
    p++;
  }
  return codewords;
}

function interleaveCodewords(dataCodewords, version) {
  const [, , ecPerBlock, blocks] = VERSION_TABLE_M[version];
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const [count, dataLen] of blocks) {
    for (let i = 0; i < count; i++) {
      const slice = dataCodewords.slice(offset, offset + dataLen);
      offset += dataLen;
      dataBlocks.push(slice);
      ecBlocks.push(Array.from(rsRemainder(slice, ecPerBlock)));
    }
  }
  const result = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) result.push(blk[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const blk of ecBlocks) result.push(blk[i]);
  }
  return result;
}

function createMatrix(size) {
  return {
    size,
    modules: Array.from({ length: size }, () => new Uint8Array(size)),
    isFunc: Array.from({ length: size }, () => new Uint8Array(size)),
  };
}

function setFunc(m, r, c, dark) {
  if (r < 0 || c < 0 || r >= m.size || c >= m.size) return;
  m.modules[r][c] = dark ? 1 : 0;
  m.isFunc[r][c] = 1;
}

function drawFinder(m, row, col) {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = row + dr;
      const c = col + dc;
      if (r < 0 || c < 0 || r >= m.size || c >= m.size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      setFunc(m, r, c, inOuter && (onBorder || inCenter));
    }
  }
}

function drawAlignment(m, centerR, centerC) {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setFunc(m, centerR + dr, centerC + dc, dist !== 1);
    }
  }
}

function computeFormatBits(mask) {
  // EC level M = 00
  const data = (0b00 << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function drawFormatBits(m, mask) {
  const bits = computeFormatBits(mask);
  const s = m.size;
  for (let i = 0; i <= 5; i++) setFunc(m, 8, i, ((bits >>> (14 - i)) & 1) === 1);
  setFunc(m, 8, 7, ((bits >>> 8) & 1) === 1);
  setFunc(m, 8, 8, ((bits >>> 7) & 1) === 1);
  setFunc(m, 7, 8, ((bits >>> 6) & 1) === 1);
  for (let i = 9; i < 15; i++) setFunc(m, 14 - i, 8, ((bits >>> (14 - i)) & 1) === 1);

  // 副本 2（左下 7 bits: b14..b8，固定 Dark Module (s-8,8)，右上 8 bits: b7..b0）
  for (let i = 0; i < 7; i++) setFunc(m, s - 1 - i, 8, ((bits >>> (14 - i)) & 1) === 1);
  setFunc(m, s - 8, 8, true);
  for (let i = 7; i < 15; i++) setFunc(m, 8, s - 15 + i, ((bits >>> (14 - i)) & 1) === 1);
}

function drawVersionBits(m, version) {
  if (version < 7) return;
  const bits = computeVersionBits(version);
  const s = m.size;
  for (let i = 0; i < 18; i++) {
    const bit = ((bits >>> i) & 1) === 1;
    const a = Math.floor(i / 3);
    const b = s - 11 + (i % 3);
    setFunc(m, a, b, bit);
    setFunc(m, b, a, bit);
  }
}

function drawFunctionPatterns(m, version) {
  const s = m.size;
  drawFinder(m, 0, 0);
  drawFinder(m, 0, s - 7);
  drawFinder(m, s - 7, 0);

  for (let i = 8; i < s - 8; i++) {
    setFunc(m, 6, i, i % 2 === 0);
    setFunc(m, i, 6, i % 2 === 0);
  }

  const align = VERSION_TABLE_M[version][4];
  for (const r of align) {
    for (const c of align) {
      if ((r === 6 && c === 6) || (r === 6 && c === s - 7) || (r === s - 7 && c === 6)) continue;
      drawAlignment(m, r, c);
    }
  }

  drawFormatBits(m, 0);
  drawVersionBits(m, version);
}

function placeDataBits(m, codewords) {
  const s = m.size;
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let right = s - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < s; vert++) {
      const r = upward ? s - 1 - vert : vert;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (m.isFunc[r][c]) continue;
        let dark = 0;
        if (bitIdx < totalBits) {
          dark = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        m.modules[r][c] = dark;
      }
    }
    upward = !upward;
  }
}

function maskCondition(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function applyMask(m, mask) {
  const s = m.size;
  for (let r = 0; r < s; r++) {
    for (let c = 0; c < s; c++) {
      if (!m.isFunc[r][c] && maskCondition(mask, r, c)) {
        m.modules[r][c] ^= 1;
      }
    }
  }
}

function penaltyScore(m) {
  const s = m.size;
  let score = 0;
  // Rule 1: runs in rows & cols
  for (let r = 0; r < s; r++) {
    let run = 1;
    for (let c = 1; c < s; c++) {
      if (m.modules[r][c] === m.modules[r][c - 1]) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else run = 1;
    }
  }
  for (let c = 0; c < s; c++) {
    let run = 1;
    for (let r = 1; r < s; r++) {
      if (m.modules[r][c] === m.modules[r - 1][c]) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else run = 1;
    }
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < s - 1; r++) {
    for (let c = 0; c < s - 1; c++) {
      const v = m.modules[r][c];
      if (v === m.modules[r][c + 1] && v === m.modules[r + 1][c] && v === m.modules[r + 1][c + 1]) {
        score += 3;
      }
    }
  }
  // Rule 4: balance
  let dark = 0;
  for (let r = 0; r < s; r++) {
    for (let c = 0; c < s; c++) dark += m.modules[r][c];
  }
  const ratio = Math.abs(dark * 100 / (s * s) - 50);
  score += Math.floor(ratio / 5) * 10;
  return score;
}

export function generateQrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text || ""));
  const version = selectVersion(bytes.length);
  const dataCodewords = encodeDataCodewords(bytes, version);
  const allCodewords = interleaveCodewords(dataCodewords, version);
  const size = version * 4 + 17;

  let bestMask = 0;
  let bestScore = Infinity;
  let bestMatrix = null;

  for (let mask = 0; mask < 8; mask++) {
    const m = createMatrix(size);
    drawFunctionPatterns(m, version);
    placeDataBits(m, allCodewords);
    applyMask(m, mask);
    drawFormatBits(m, mask);
    const sc = penaltyScore(m);
    if (sc < bestScore) {
      bestScore = sc;
      bestMask = mask;
      bestMatrix = m;
    }
  }
  void bestMask;
  return bestMatrix.modules;
}

export function generateQrSvg(text, { margin = 2, darkColor = "#2c2520", lightColor = "#ffffff" } = {}) {
  const modules = generateQrMatrix(text);
  const size = modules.length;
  const total = size + margin * 2;
  const rects = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) {
        rects.push(`M${c + margin},${r + margin}h1v1h-1z`);
      }
    }
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges">`,
    `<rect width="${total}" height="${total}" fill="${lightColor}"/>`,
    `<path d="${rects.join("")}" fill="${darkColor}"/>`,
    `</svg>`,
  ].join("");
}


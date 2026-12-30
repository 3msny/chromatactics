export default function createCampaignCodec({
  GRID_N, CELLS, COLORS, CHAR_TO_COLOR, COORDS, CARD_RULES, GAME_RULES, mkCard
}) {
  const TOKEN_TO_RULE = GAME_RULES.tokenToKey;
  // =========================================================================
  // 2. COMPACT CAMPAIGN ENCODING (VERSIONED JSON + COMPACT TOKENS)
  // =========================================================================
  function encodeCard(c) {
    const col = COLORS[c.color]?.code || 'R';
    const r = CARD_RULES[c.rule];
    const token = GAME_RULES.byKey[c.rule]?.token;
    if (!r || !token) return `${col}:blank`;
    if (!r.needsVal && !r.needsTarget) return `${col}:${token}`;
    if (r.needsVal && !r.needsTarget) return `${col}:${token}:${c.value}`;
    const tgt = COLORS[c.targetColor | 0]?.code || 'R';
    return `${col}:${token}:${c.value}${tgt}`;
  }

  function decodeCard(tok) {
    if (tok && typeof tok === 'object') {
      return mkCard(tok.color | 0, CARD_RULES[tok.rule] ? tok.rule : 'blank', Number(tok.value) || 0, tok.targetColor | 0);
    }
    const parts = String(tok || '').trim().split(':');
    const color = CHAR_TO_COLOR[(parts[0] || 'R').toUpperCase()] ?? 0;
    const rawRule = (parts[1] || 'blank').trim();
    const rule = TOKEN_TO_RULE[rawRule] || (CARD_RULES[rawRule] ? rawRule : 'blank');
    const r = CARD_RULES[rule];
    let value = 0, targetColor = 0;
    const arg = (parts[2] || '').trim();
    if (r.needsTarget && arg) {
      const m = arg.match(/^(-?\d+)([RBGYP])$/i);
      if (m) {
        value = parseInt(m[1], 10) || 0;
        targetColor = CHAR_TO_COLOR[m[2].toUpperCase()] ?? 0;
      }
    } else if (r.needsVal && arg) {
      value = parseInt(arg, 10) || 0;
    }
    return mkCard(color, rule, value, targetColor);
  }

  function encodeBoard(starter) {
    const out = [];
    for (let i = 0; i < CELLS; i++) {
      if (starter[i] >= 0 && COLORS[starter[i]]) {
        out.push(COORDS[i] + COLORS[starter[i]].code);
      }
    }
    return out.join(',');
  }

  function decodeBoard(src, size = 6) {
    const board = Array(CELLS).fill(-1);
    if (Array.isArray(src)) {
      if (src.length === 16) {
        for (let r = 0; r < 4; r++) {
          for (let c = 0; c < 4; c++) board[(r + 1) * GRID_N + (c + 1)] = src[r * 4 + c];
        }
        return board;
      }
      for (let i = 0; i < Math.min(CELLS, src.length); i++) board[i] = src[i];
      return board;
    }
    if (typeof src === 'string' && src.trim()) {
      const offset = size === 4 ? 1 : 0;
      src.split(',').forEach(item => {
        const m = item.trim().match(/^([A-F])([1-6])([RBGYP])$/i);
        if (!m) return;
        const c = (m[1].toUpperCase().charCodeAt(0) - 65) + offset;
        const r = (parseInt(m[2], 10) - 1) + offset;
        const col = CHAR_TO_COLOR[m[3].toUpperCase()];
        if (r >= 0 && r < GRID_N && c >= 0 && c < GRID_N && col !== undefined) {
          board[r * GRID_N + c] = col;
        }
      });
    }
    return board;
  }

  function encodeLevel(lv) {
    return {
      id: lv.id || ('lvl_' + Math.random().toString(36).slice(2, 7)),
      name: lv.name || 'Untitled',
      size: GRID_N,
      seq: lv.turnSeq.join(''),
      board: encodeBoard(lv.starter),
      p: lv.pHand.map(encodeCard),
      c: lv.cHand.map(encodeCard)
    };
  }

  function decodeLevel(raw, idx = 0) {
    const id = String(raw.id || `lvl_${String(idx + 1).padStart(2, '0')}`);
    const name = String(raw.name || `Level ${idx + 1}`);
    const starter = decodeBoard(raw.board !== undefined ? raw.board : raw.starter, raw.size || 6);
    const turnSeq = typeof raw.seq === 'string'
      ? raw.seq.toUpperCase().split('').filter(ch => ch === 'P' || ch === 'C')
      : (Array.isArray(raw.turnSeq) ? raw.turnSeq.filter(ch => ch === 'P' || ch === 'C') : []);
    const pHand = (Array.isArray(raw.p) ? raw.p : (raw.pHand || [])).map(decodeCard);
    const cHand = (Array.isArray(raw.c) ? raw.c : (raw.cHand || [])).map(decodeCard);
    return { id, name, starter, turnSeq, pHand, cHand };
  }

  function encodeCampaign(levels) {
    return { version: 1, levels: levels.map(encodeLevel) };
  }

  function levelHash(lv) {
    const e = encodeLevel(lv);
    return `${e.seq}|${e.board}|${e.p.join(';')}|${e.c.join(';')}`;
  }

  // Calibrated Default Campaign (All 7 levels strictly winnable > 0 under exact optimal play)
  const DEFAULT_CAMPAIGN_DATA = {
    version: 1,
    levels: [
      {
        id: 'lvl_01_spark',
        name: 'First Spark',
        size: 6,
        seq: 'PCPC',
        board: 'C3R,E3B,B4R,D4R',
        p: ['R:adj8:3R', 'B:flat:2'],
        c: ['B:board:2R', 'B:flat:2']
      },
      {
        id: 'lvl_02_center',
        name: 'Center Control',
        size: 6,
        seq: 'PCPCPC',
        board: 'C3R,D4B',
        p: ['R:blank', 'R:adj8:3R', 'B:board:2R'],
        c: ['B:blank', 'B:adj8:3B', 'R:flat:5']
      },
      {
        id: 'lvl_03_tempo',
        name: 'Double Tempo',
        size: 6,
        seq: 'PCCPPC',
        board: 'C3R,E3R,D2B,D4B',
        p: ['R:blank', 'R:adj8:3R', 'G:board:2R'],
        c: ['B:blank', 'B:adj8:3B', 'G:flat:6']
      },
      {
        id: 'lvl_04_crossfire',
        name: 'Crossfire',
        size: 6,
        seq: 'CPPCPC',
        board: 'C2R,B3B,E4B,C5R',
        p: ['R:adj4:3R', 'R:rc:2R', 'B:flat:3'],
        c: ['B:adj4:3B', 'G:rc:2R', 'G:flat:2']
      },
      {
        id: 'lvl_05_chroma',
        name: 'Chroma Harvest',
        size: 6,
        seq: 'PCPCCP',
        board: 'B2Y,C3P,D4B,E5G',
        p: ['R:uniq:2', 'G:pair:6P', 'Y:adj8:3P'],
        c: ['P:uniq:2', 'B:pair:5Y', 'G:flat:4']
      },
      {
        id: 'lvl_06_corners',
        name: 'Quiet Corners',
        size: 6,
        seq: 'PPCCPC',
        board: 'C3R,D3G,C4G,D4R',
        p: ['G:empty8:1', 'Y:anti:1R', 'R:adj8:3G'],
        c: ['R:empty8:1', 'B:anti:2G', 'G:flat:8']
      },
      {
        id: 'lvl_07_grandmaster',
        name: 'Grandmaster 6×6',
        size: 6,
        seq: 'CPCPPCP',
        board: 'B2R,E2B,C3G,D4R,B5P,E5G',
        p: ['R:blank', 'R:adj8:2R', 'P:board:2R', 'Y:pair:5G'],
        c: ['B:adj8:2R', 'G:rc:2G', 'R:board:2R']
      }
    ]
  };


  return {
    encodeCard,
    decodeCard,
    encodeBoard,
    decodeBoard,
    encodeLevel,
    decodeLevel,
    encodeCampaign,
    levelHash,
    DEFAULT_CAMPAIGN_DATA
  };
}

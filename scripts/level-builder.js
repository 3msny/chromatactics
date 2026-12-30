'use strict';

function createLevelBuilder(deps) {
  const {
    geometry: { GRID_N, CELLS, COLORS, COORDS },
    cards: { CARD_RULES, GAME_RULES, mkCard, renderCardHTML },
    levels: { clone, decodeLevel, encodeLevel, levelHash, buildSolvePayloadFromLevel },
    solver: { solverClient, solvePositionAsync, startUnboundedSolve, rememberExactSolve },
    host: {
      KEY_BUILDER_DRAFT, toast, fmtSigned, saveSolveCache, renderCandidateRows,
      clearTimers, saveCampaign, loadLevelByIndex, copyText
    },
    state: { getCampaign, getActiveLevel, getSolveCache }
  } = deps;
  // =========================================================================
  // 9. DEV: CUSTOM LEVEL BUILDER, INTERACTIVE CARD DESIGNER & OPTIMAL LINE
  // =========================================================================
  let bEditingIdx = 0;
  let bLevel = null;
  let bBrush = 0; // -1 empty, 0..4 colors
  let dCard = mkCard(0, 'adj8_color', 2, 0);
  let dEditRef = null; // { side: 'P'|'C', idx: number } or null
  let bSolution = null; // { levelHash, res, steps: [...], stepIdx: number }
  let bOriginalHash = null;
  let bDirty = false;
  let exactVerifyRun = null;
  let builderCandidateRunId = 0;

  function saveBuilderDraft() {
    if (!bLevel) return;
    try {
      localStorage.setItem(KEY_BUILDER_DRAFT, JSON.stringify({
        editingIdx: bEditingIdx,
        level: bLevel
      }));
    } catch (_) {}
  }

  function clearBuilderDraft() {
    bDirty = false;
    try {
      localStorage.removeItem(KEY_BUILDER_DRAFT);
    } catch (_) {}
  }

  function restoreBuilderDraft(idx) {
    try {
      const raw = localStorage.getItem(KEY_BUILDER_DRAFT);
      if (!raw) return false;
      const draft = JSON.parse(raw);
      if (!draft || !draft.level) return false;
      if (draft.editingIdx !== idx) return false;
      bLevel = decodeLevel(draft.level, idx >= 0 ? idx : getCampaign().length);
      toast('Unsaved builder draft restored');
      return true;
    } catch (_) {
      return false;
    }
  }

  function markBuilderDirty() {
    bDirty = true;
    saveBuilderDraft();
    if (bSolution && bSolution.hash !== levelHash(bLevel)) {
      document.getElementById('bSolStale').style.display = 'inline-block';
      document.getElementById('bCandidatePanel').style.display = 'none';
    }
    syncBuilderJsonBox();
    renderBuilderValidation();
  }

  function closeBuilderModal() {
    const modal = document.getElementById('builderModal');
    if (bDirty) {
      saveBuilderDraft();
      const leave = window.confirm(
        'You have unsaved custom-level changes. Leave the builder and keep this draft?'
      );
      if (!leave) return false;
    }
    cancelExactVerification();
    modal.classList.remove('open');
    return true;
  }

  function openBuilderForIndex(idx) {
    clearTimers();
    bEditingIdx = idx;
    bLevel = clone(getCampaign()[idx] || getActiveLevel());
    dEditRef = null;
    bSolution = null;
    bDirty = false;
    if (restoreBuilderDraft(idx)) bDirty = true;
    bOriginalHash = levelHash(bLevel);
    document.getElementById('bModalTitle').textContent = `Custom Level Builder — Slot #${idx + 1}`;
    document.getElementById('bMsg').style.display = 'none';
    document.getElementById('bSolPanel').style.display = 'none';
    document.getElementById('bCandidatePanel').style.display = 'none';
    document.getElementById('builderModal').classList.add('open');
    initDesignerControls();
    renderBuilderAll();
  }

  function openBuilderForNew() {
    clearTimers();
    bEditingIdx = -1;
    bLevel = {
      id: 'lvl_' + Math.random().toString(36).slice(2, 7),
      name: `Level ${getCampaign().length + 1}`,
      starter: Array(CELLS).fill(-1),
      turnSeq: ['P', 'C', 'P', 'C'],
      pHand: [mkCard(0, 'adj8_color', 3, 0), mkCard(1, 'flat', 2, 0)],
      cHand: [mkCard(1, 'board_color', 2, 0), mkCard(1, 'flat', 2, 0)]
    };
    bLevel.starter[2 * GRID_N + 2] = 0;
    bLevel.starter[3 * GRID_N + 3] = 0;
    dEditRef = null;
    bSolution = null;
    bDirty = false;
    if (restoreBuilderDraft(-1)) bDirty = true;
    bOriginalHash = levelHash(bLevel);
    document.getElementById('bModalTitle').textContent = 'Custom Level Builder — New Level';
    document.getElementById('bMsg').style.display = 'none';
    document.getElementById('bSolPanel').style.display = 'none';
    document.getElementById('bCandidatePanel').style.display = 'none';
    document.getElementById('builderModal').classList.add('open');
    initDesignerControls();
    renderBuilderAll();
  }

  function validateBuilderLevel(lv) {
    const pMoves = lv.turnSeq.filter(x => x === 'P').length;
    const cMoves = lv.turnSeq.filter(x => x === 'C').length;
    const emptyCells = lv.starter.filter(x => x === -1).length;
    if (lv.turnSeq.length === 0) return 'Add at least 1 move to Turn Sequence';
    if (pMoves !== lv.pHand.length) return `Your moves (${pMoves}) ≠ Your hand (${lv.pHand.length})`;
    if (cMoves !== lv.cHand.length) return `CPU moves (${cMoves}) ≠ CPU hand (${lv.cHand.length})`;
    if (lv.turnSeq.length > emptyCells) return `Moves (${lv.turnSeq.length}) exceed empty squares (${emptyCells})`;
    if (lv.pHand.length > 8 || lv.cHand.length > 8) return 'Max 8 cards per hand';
    return null;
  }

  function buildSpatialDiagramHTML(diagramType) {
    const starR = 2, starC = 2;
    let html = '<div class="spatial-mini">';
    for (let r = 0; r < GRID_N; r++) {
      for (let c = 0; c < GRID_N; c++) {
        let cls = 'sm-cell';
        let txt = '';
        const dr = Math.abs(r - starR), dc = Math.abs(c - starC);
        if (r === starR && c === starC) {
          cls += ' star'; txt = '★';
        } else if (diagramType === 'board') {
          cls += ' hit';
        } else if (diagramType === 'anti') {
          cls += ' anti-hit';
        } else if (diagramType === 'adj8' && dr <= 1 && dc <= 1) {
          cls += ' hit';
        } else if (diagramType === 'empty8' && dr <= 1 && dc <= 1) {
          cls += ' empty-hit';
        } else if (diagramType === 'adj4' && dr + dc === 1) {
          cls += ' hit';
        } else if ((diagramType === 'rowcol' || diagramType === 'row') && r === starR) {
          cls += ' hit';
        } else if ((diagramType === 'rowcol' || diagramType === 'column') && c === starC) {
          cls += ' hit';
        }
        html += `<div class="${cls}">${txt}</div>`;
      }
    }
    html += '</div>';
    return html;
  }

  let designerInitialized = false;
  function initDesignerControls() {
    if (designerInitialized) {
      syncDesignerInputsFromCard();
      return;
    }
    designerInitialized = true;

    // Color swatches
    const sw = document.getElementById('dSwatches');
    sw.innerHTML = '';
    COLORS.forEach(c => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `swatch-btn c-${c.id}`;
      btn.title = c.name;
      btn.dataset.cid = c.id;
      btn.onclick = () => { dCard.color = c.id; syncDesignerInputsFromCard(); };
      sw.appendChild(btn);
    });

    // Grouped Rule Dropdown
    const ruleSel = document.getElementById('dRuleSelect');
    ruleSel.innerHTML = '';
    const groups = {};
    Object.entries(CARD_RULES).forEach(([key, r]) => {
      if (!groups[r.group]) groups[r.group] = [];
      groups[r.group].push([key, r]);
    });
    Object.entries(groups).forEach(([gName, entries]) => {
      const og = document.createElement('optgroup');
      og.label = gName;
      entries.forEach(([key, r]) => {
        const opt = document.createElement('option');
        opt.value = key;
        opt.textContent = r.label;
        og.appendChild(opt);
      });
      ruleSel.appendChild(og);
    });
    ruleSel.onchange = () => {
      dCard.rule = ruleSel.value;
      const r = CARD_RULES[dCard.rule];
      if (!r.needsVal) dCard.value = 0;
      else if (dCard.value === 0) dCard.value = 2;
      syncDesignerInputsFromCard();
    };

    // Value Input
    const valIn = document.getElementById('dValInput');
    valIn.oninput = () => {
      dCard.value = parseInt(valIn.value, 10) || 0;
      renderDesignerPreview();
    };

    // Target Color Select
    const tgtSel = document.getElementById('dTgtSelect');
    tgtSel.innerHTML = '';
    COLORS.forEach(c => {
      const opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = c.name;
      tgtSel.appendChild(opt);
    });
    tgtSel.onchange = () => {
      dCard.targetColor = parseInt(tgtSel.value, 10) || 0;
      renderDesignerPreview();
    };

    // 10 Rules Reference Guide
    const guideGrid = document.getElementById('bGuideGrid');
    guideGrid.innerHTML = '';
    Object.entries(CARD_RULES).forEach(([key, r]) => {
      const sample = mkCard(0, key, r.needsVal ? 2 : 0, 0);
      const card = document.createElement('div');
      card.className = 'guide-card';
      card.innerHTML = `
        <div style="display:flex;gap:10px;align-items:flex-start;">
          ${buildSpatialDiagramHTML(r.diagram)}
          <div style="flex:1;min-width:0;">
            <div style="font-size:11.5px;font-weight:800;margin-bottom:3px;">${r.label}</div>
            <div style="font-size:11px;color:var(--text-dim);line-height:1.35;">${r.explain(sample)}</div>
          </div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
          <span class="mono" style="font-size:10px;color:var(--text-muted);">token: ${GAME_RULES.byKey[key].token}</span>
          <button class="btn" style="padding:3px 8px;font-size:10.5px;">Load into Designer</button>
        </div>
      `;
      card.querySelector('button').onclick = () => {
        dCard.rule = key;
        if (r.needsVal && dCard.value === 0) dCard.value = 2;
        syncDesignerInputsFromCard();
        document.getElementById('bGuideDrawer').style.display = 'none';
      };
      guideGrid.appendChild(card);
    });

    // Brushes for Starter Board Painter
    const brushes = document.getElementById('bBrushes');
    brushes.innerHTML = '';
    [{ id: -1, label: 'Erase', cls: '' }, ...COLORS.map(c => ({ id: c.id, label: c.name, cls: `c-${c.id}` }))].forEach(b => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.dataset.brush = b.id;
      btn.style.padding = '4px 8px';
      btn.style.fontSize = '11px';
      btn.textContent = b.label;
      btn.onclick = () => { bBrush = b.id; renderBuilderBrushes(); };
      brushes.appendChild(btn);
    });

    syncDesignerInputsFromCard();
  }

  function syncDesignerInputsFromCard() {
    document.querySelectorAll('#dSwatches .swatch-btn').forEach(btn => {
      btn.classList.toggle('active', parseInt(btn.dataset.cid, 10) === dCard.color);
    });
    document.getElementById('dRuleSelect').value = dCard.rule;
    const r = CARD_RULES[dCard.rule];
    document.getElementById('dValGroup').style.display = r.needsVal ? 'flex' : 'none';
    document.getElementById('dValLabel').textContent = r.valLabel || 'Value';
    document.getElementById('dValInput').value = dCard.value;
    document.getElementById('dTgtGroup').style.display = r.needsTarget ? 'flex' : 'none';
    document.getElementById('dTgtSelect').value = dCard.targetColor | 0;

    // Edit mode buttons
    const editing = dEditRef !== null;
    document.getElementById('dTitle').textContent = editing
      ? `Editing ${dEditRef.side === 'P' ? 'Your' : 'CPU'} Card #${dEditRef.idx + 1}`
      : 'Interactive Card Designer';
    document.getElementById('dAddP').style.display = editing ? 'none' : 'inline-block';
    document.getElementById('dAddC').style.display = editing ? 'none' : 'inline-block';
    document.getElementById('dUpdate').style.display = editing ? 'inline-block' : 'none';
    document.getElementById('dCancelEdit').style.display = editing ? 'inline-block' : 'none';

    renderDesignerPreview();
  }

  function renderDesignerPreview() {
    const prev = document.getElementById('dPreviewCard');
    prev.className = `play-card c-${dCard.color}`;
    prev.innerHTML = renderCardHTML(dCard, false);

    const r = CARD_RULES[dCard.rule];
    document.getElementById('dExplainBox').innerHTML = `
      <div class="rule-explain-top">
        ${buildSpatialDiagramHTML(r.diagram)}
        <div style="flex:1;min-width:0;">
          <div class="rule-desc-txt">${r.explain(dCard)}</div>
          <div class="rule-self-note">${r.selfNote}</div>
        </div>
      </div>
      <div class="rule-example">${r.example(dCard)}</div>
    `;
  }

  function renderBuilderAll() {
    document.getElementById('bNameInput').value = bLevel.name || '';
    document.getElementById('bIdInput').value = bLevel.id || '';
    renderBuilderHands();
    renderBuilderBrushes();
    renderBuilderMiniGrid();
    renderBuilderSeq();
    renderBuilderValidation();
    syncBuilderJsonBox();
  }

  function renderBuilderBrushes() {
    document.querySelectorAll('#bBrushes button').forEach(btn => {
      const id = parseInt(btn.dataset.brush, 10);
      const active = id === bBrush;
      btn.style.borderColor = active ? '#e6e9ef' : '';
      btn.style.background = active ? (id >= 0 ? `var(--${['red','blue','green','yellow','purple'][id]}-1)` : '#353e4f') : '';
      btn.style.color = active && id === 3 ? '#1a1812' : '';
    });
  }

  function renderBuilderHands() {
    document.getElementById('bPCount').textContent = bLevel.pHand.length;
    document.getElementById('bCCount').textContent = bLevel.cHand.length;

    const renderSide = (side, arr, el) => {
      el.innerHTML = '';
      arr.forEach((card, idx) => {
        const div = document.createElement('div');
        div.className = `b-mini-card c-${card.color}`;
        if (dEditRef && dEditRef.side === side && dEditRef.idx === idx) div.classList.add('editing');
        div.innerHTML = `
          ${renderCardHTML(card, false)}
          <div class="b-card-actions">
            <button type="button" class="b-icon-btn" data-a="edit" title="Edit">✎</button>
            <button type="button" class="b-icon-btn" data-a="dup" title="Duplicate">⧉</button>
            <button type="button" class="b-icon-btn" data-a="swap" title="Move to other hand">⇄</button>
            <button type="button" class="b-icon-btn" data-a="del" title="Delete">×</button>
          </div>
        `;
        div.querySelector('[data-a="edit"]').onclick = () => {
          dEditRef = { side, idx };
          dCard = clone(card);
          syncDesignerInputsFromCard();
          renderBuilderHands();
        };
        div.querySelector('[data-a="dup"]').onclick = () => {
          if (arr.length >= 8) { toast('Max 8 cards per hand'); return; }
          arr.splice(idx + 1, 0, clone(card));
          renderBuilderHands();
          markBuilderDirty();
        };
        div.querySelector('[data-a="swap"]').onclick = () => {
          const other = side === 'P' ? bLevel.cHand : bLevel.pHand;
          if (other.length >= 8) { toast('Target hand is full (max 8)'); return; }
          const [moved] = arr.splice(idx, 1);
          other.push(moved);
          if (dEditRef && dEditRef.side === side) dEditRef = null;
          syncDesignerInputsFromCard();
          renderBuilderHands();
          markBuilderDirty();
        };
        div.querySelector('[data-a="del"]').onclick = () => {
          arr.splice(idx, 1);
          if (dEditRef && dEditRef.side === side) dEditRef = null;
          syncDesignerInputsFromCard();
          renderBuilderHands();
          markBuilderDirty();
        };
        el.appendChild(div);
      });
    };

    renderSide('P', bLevel.pHand, document.getElementById('bPHand'));
    renderSide('C', bLevel.cHand, document.getElementById('bCHand'));
  }

  function renderBuilderMiniGrid() {
    const grid = document.getElementById('bMiniGrid');
    grid.innerHTML = '';
    for (let i = 0; i < CELLS; i++) {
      const col = bLevel.starter[i];
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'mini-cell' + (col >= 0 ? ` c-${col}` : '');
      cell.textContent = COORDS[i];
      cell.onclick = () => {
        bLevel.starter[i] = (bLevel.starter[i] === bBrush) ? -1 : bBrush;
        renderBuilderMiniGrid();
        markBuilderDirty();
      };
      grid.appendChild(cell);
    }
  }

  function renderBuilderSeq() {
    const el = document.getElementById('bSeqList');
    el.innerHTML = '';
    if (!bLevel.turnSeq.length) {
      el.innerHTML = '<span style="font-size:11px;color:var(--text-muted);">No moves scheduled yet.</span>';
      return;
    }
    bLevel.turnSeq.forEach((who, idx) => {
      const sq = document.createElement('button');
      sq.type = 'button';
      sq.className = `seq-sq ${who === 'P' ? 'p' : 'c'}`;
      sq.title = `Move ${idx + 1}: ${who === 'P' ? 'You' : 'CPU'} (click to toggle)`;
      sq.onclick = () => {
        bLevel.turnSeq[idx] = who === 'P' ? 'C' : 'P';
        renderBuilderSeq();
        markBuilderDirty();
      };
      el.appendChild(sq);
    });
  }

  function renderBuilderValidation() {
    const err = validateBuilderLevel(bLevel);
    const pill = document.getElementById('bValPill');
    if (err) {
      pill.className = 'val-pill bad';
      pill.textContent = err;
    } else {
      pill.className = 'val-pill ok';
      pill.textContent = `Valid · ${bLevel.turnSeq.length} plies (${bLevel.pHand.length}P / ${bLevel.cHand.length}C)`;
    }
  }

  function syncBuilderJsonBox() {
    document.getElementById('bJsonTa').value = JSON.stringify(encodeLevel(bLevel), null, 2);
  }

  // Optimal Solution Line Playback inside Builder
  function renderBuilderSolution() {
    const panel = document.getElementById('bSolPanel');
    if (!bSolution) { panel.style.display = 'none'; return; }
    panel.style.display = 'flex';

    const { res, steps, stepIdx, levelSnap } = bSolution;
    const sumEl = document.getElementById('bSolSummary');
    const approximate = res.status !== 'EXACT';
    if (res.valueForP > 0) {
      sumEl.className = approximate ? 'val-pill warn' : 'val-pill ok';
      sumEl.textContent = `${approximate ? 'APPROX WIN' : 'WINNABLE'} (+${res.valueForP}) · ${res.status} · ${res.elapsedMs}ms`;
    } else if (res.valueForP === 0) {
      sumEl.className = 'val-pill warn';
      sumEl.textContent = `${approximate ? 'APPROX DRAW' : 'DRAW AT BEST'} (0 — not sufficient) · ${res.status}`;
    } else {
      sumEl.className = approximate ? 'val-pill warn' : 'val-pill bad';
      sumEl.textContent = `${approximate ? 'APPROX LOSS' : 'UNWINNABLE'} (${res.valueForP}) · ${res.status}`;
    }

    document.getElementById('bSolStepLabel').textContent = `Move ${stepIdx}/${steps.length}`;
    document.getElementById('bSolFirst').disabled = stepIdx <= 0;
    document.getElementById('bSolPrev').disabled = stepIdx <= 0;
    document.getElementById('bSolNext').disabled = stepIdx >= steps.length;
    document.getElementById('bSolLast').disabled = stepIdx >= steps.length;

    // Reconstruct board at stepIdx
    const board = levelSnap.starter.slice();
    const owners = levelSnap.starter.map(c => c >= 0 ? 'S' : null);
    const cellPts = Array(CELLS).fill(null);
    let latestCell = -1;
    for (let i = 0; i < stepIdx; i++) {
      const st = steps[i];
      board[st.cell] = st.card.color;
      owners[st.cell] = st.who;
      cellPts[st.cell] = st.pts;
      if (i === stepIdx - 1) latestCell = st.cell;
    }

    const sBoard = document.getElementById('bSolBoard');
    sBoard.innerHTML = '';
    for (let i = 0; i < CELLS; i++) {
      const col = board[i];
      const div = document.createElement('div');
      div.className = 'sol-cell' + (col >= 0 ? ` c-${col}` : '') + (i === latestCell ? ' latest' : '');
      const dotCls = owners[i] === 'P' ? 'p' : (owners[i] === 'C' ? 'c' : (owners[i] === 'S' ? 's' : ''));
      div.innerHTML = `
        <div class="sol-cell-top">
          ${dotCls ? `<span class="owner-dot ${dotCls}"></span>` : '<span></span>'}
          <span class="sol-cell-coord">${COORDS[i]}</span>
        </div>
        <div class="sol-cell-pts">${cellPts[i] !== null ? fmtSigned(cellPts[i]) : ''}</div>
      `;
      sBoard.appendChild(div);
    }

    const stepsEl = document.getElementById('bSolSteps');
    stepsEl.innerHTML = '';
    steps.forEach((st, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sol-step' + (idx + 1 === stepIdx ? ' active' : '') + (idx + 1 > stepIdx ? ' future' : '');
      const col = COLORS[st.card.color];
      btn.innerHTML = `
        <span class="sol-step-num">#${idx + 1}</span>
        <span class="sol-who ${st.who === 'P' ? 'p' : 'c'}">${st.who === 'P' ? 'YOU' : 'CPU'}</span>
        <span class="sol-card-desc">
          <span class="sol-dot" style="background:${col.hex};"></span>
          <span>${col.name} · ${CARD_RULES[st.card.rule].short(st.card)}</span>
        </span>
        <span class="sol-sq-badge">${COORDS[st.cell]}</span>
        <span class="sol-score-col">
          <span style="color:${st.pts >= 0 ? 'var(--good)' : 'var(--bad)'};font-weight:800;">${fmtSigned(st.pts)}</span>
          <span style="color:var(--text-muted);margin-left:5px;">(${st.pTotal}:${st.cTotal})</span>
        </span>
      `;
      btn.onclick = () => {
        bSolution.stepIdx = idx + 1;
        renderBuilderSolution();
      };
      stepsEl.appendChild(btn);
    });
  }

  function saveBuilderSolution(snap, res) {
    const hash = levelHash(snap);
    getSolveCache()[hash] = { val: res.valueForP, status: res.status };
    saveSolveCache();

    // Build annotated step list
    let pTot = 0, cTot = 0;
    const steps = res.pv.map(mv => {
      const card = mv.who === 'P' ? snap.pHand[mv.cardIdx] : snap.cHand[mv.cardIdx];
      if (mv.who === 'P') pTot += mv.pts;
      else cTot += mv.pts;
      return {
        who: mv.who,
        card,
        cell: mv.cell,
        pts: mv.pts,
        pTotal: pTot,
        cTotal: cTot
      };
    });

    bSolution = { hash, res, steps, stepIdx: steps.length, levelSnap: snap };
    document.getElementById('bSolStale').style.display = levelHash(bLevel) === hash ? 'none' : 'inline-block';
    if (levelHash(bLevel) === hash) renderBuilderCandidates(snap, res);
    else document.getElementById('bCandidatePanel').style.display = 'none';
    renderBuilderSolution();
  }

  function renderBuilderCandidates(levelSnap, res, message = '') {
    const panel = document.getElementById('bCandidatePanel');
    const status = document.getElementById('bCandidateStatus');
    const note = document.getElementById('bCandidateNote');
    panel.style.display = 'flex';

    if (!res) {
      status.className = 'val-pill';
      status.textContent = message || 'Searching…';
      note.textContent = message === 'Cancelled'
        ? 'Search cancelled; candidate evaluations are unavailable.'
        : (message === 'Error'
          ? 'Search failed before candidate evaluations were returned.'
          : (solverClient.workerAvailable
            ? 'Live candidate estimates will appear as root moves finish.'
            : 'Live updates require Web Workers; this browser is using the synchronous solver fallback.'));
      renderCandidateRows('bCands', [], []);
      return;
    }

    const exact = res.status === 'EXACT';
    status.className = exact ? 'val-pill ok' : 'val-pill warn';
    status.textContent = exact ? 'EXACT' : `ESTIMATE · ${res.status}`;
    note.textContent = 'Expected final point differential (YOU − CPU); candidate values are search estimates.';
    const isP = levelSnap.turnSeq[0] === 'P';
    renderCandidateRows('bCands', res.candidates || [], isP ? levelSnap.pHand : levelSnap.cHand);
    if (!res.candidates?.length) {
      note.textContent = 'No candidate evaluations were returned for this position.';
    }
  }

  function renderBuilderCandidateProgress(levelSnap, progress, runId) {
    if (runId !== builderCandidateRunId || !bLevel || levelHash(bLevel) !== levelHash(levelSnap)) return;
    const status = document.getElementById('bCandidateStatus');
    status.className = 'val-pill warn';
    status.textContent = `SEARCHING · depth ${progress.depth}/${progress.maxDepth} · ${progress.searchedMoves}/${progress.totalMoves} moves`;
    document.getElementById('bCandidateNote').textContent =
      'Live estimates from the current search depth; unsearched moves are omitted and values may change.';
    const isP = levelSnap.turnSeq[0] === 'P';
    renderCandidateRows('bCands', progress.candidates, isP ? levelSnap.pHand : levelSnap.cHand);
  }

  function cancelExactVerification() {
    if (!exactVerifyRun) return;
    const run = exactVerifyRun;
    exactVerifyRun = null;
    run.cancel();
    document.getElementById('bExactVerify').disabled = false;
    document.getElementById('bExactVerify').textContent = 'Exact Verify (No Timeout)';
    document.getElementById('bVerify').disabled = false;
    document.getElementById('bCancelExactVerify').style.display = 'none';
  }

  async function verifyBuilderLevel() {
    if (exactVerifyRun) return;
    const err = validateBuilderLevel(bLevel);
    const msgEl = document.getElementById('bMsg');
    if (err) {
      msgEl.style.display = 'block';
      msgEl.className = 'val-pill bad';
      msgEl.textContent = err;
      return;
    }
    msgEl.style.display = 'block';
    msgEl.className = 'val-pill';
    msgEl.textContent = 'Running exact 6×6 solver…';

    const snap = clone(bLevel);
    const candidateRunId = ++builderCandidateRunId;
    renderBuilderCandidates(snap, null);
    try {
      const res = await solvePositionAsync(buildSolvePayloadFromLevel(snap, {
        wantPV: true,
        wantCandidates: true,
        timeLimitMs: 4500
      }), {
        onProgress: progress => renderBuilderCandidateProgress(snap, progress, candidateRunId)
      });
      saveBuilderSolution(snap, res);
      msgEl.style.display = 'none';
    } catch (error) {
      renderBuilderCandidates(null, null, 'Error');
      document.getElementById('bCandidateNote').textContent = `Candidate analysis failed: ${error.message}`;
      msgEl.className = 'val-pill bad';
      msgEl.textContent = `Solver failed: ${error.message}`;
    }
  }

  async function verifyBuilderLevelUnbounded() {
    if (exactVerifyRun) return;
    const err = validateBuilderLevel(bLevel);
    const msgEl = document.getElementById('bMsg');
    if (err) {
      msgEl.style.display = 'block';
      msgEl.className = 'val-pill bad';
      msgEl.textContent = err;
      return;
    }

    const snap = clone(bLevel);
    const candidateRunId = ++builderCandidateRunId;
    const payload = buildSolvePayloadFromLevel(snap, { wantPV: true, wantCandidates: true });
    renderBuilderCandidates(snap, null);
    let run = null;
    try {
      run = startUnboundedSolve(payload, {
        onProgress: progress => renderBuilderCandidateProgress(snap, progress, candidateRunId)
      });
      exactVerifyRun = run;
      document.getElementById('bExactVerify').disabled = true;
      document.getElementById('bExactVerify').textContent = 'Searching…';
      document.getElementById('bVerify').disabled = true;
      document.getElementById('bCancelExactVerify').style.display = 'inline-block';
      msgEl.style.display = 'block';
      msgEl.className = 'val-pill';
      msgEl.textContent = 'Exact search running without a timeout…';

      const res = await run.promise;
      if (exactVerifyRun !== run) return;
      rememberExactSolve(payload, res);
      saveBuilderSolution(snap, res);
      msgEl.className = res.status === 'EXACT' ? 'val-pill ok' : 'val-pill warn';
      msgEl.textContent = `Exact search finished · ${res.status} · ${res.elapsedMs}ms`;
    } catch (err) {
      if (err.name === 'AbortError') {
        renderBuilderCandidates(null, null, 'Cancelled');
        msgEl.className = 'val-pill warn';
        msgEl.textContent = 'Exact verification canceled';
      } else {
        renderBuilderCandidates(null, null, 'Error');
        document.getElementById('bCandidateNote').textContent = `Candidate analysis failed: ${err.message}`;
        msgEl.className = 'val-pill bad';
        msgEl.textContent = `Exact verification failed: ${err.message}`;
      }
      msgEl.style.display = 'block';
    } finally {
      if (exactVerifyRun === run) {
        exactVerifyRun = null;
        document.getElementById('bExactVerify').disabled = false;
        document.getElementById('bExactVerify').textContent = 'Exact Verify (No Timeout)';
        document.getElementById('bVerify').disabled = false;
        document.getElementById('bCancelExactVerify').style.display = 'none';
      }
    }
  }

  // Builder Modal events
  document.getElementById('bNameInput').oninput = (e) => { bLevel.name = e.target.value; markBuilderDirty(); };
  document.getElementById('bIdInput').oninput = (e) => { bLevel.id = e.target.value.trim() || bLevel.id; markBuilderDirty(); };

  document.getElementById('bToggleGuide').onclick = () => {
    const g = document.getElementById('bGuideDrawer');
    g.style.display = g.style.display === 'none' ? 'flex' : 'none';
  };
  document.getElementById('bCloseGuide').onclick = () => {
    document.getElementById('bGuideDrawer').style.display = 'none';
  };

  document.getElementById('dAddP').onclick = () => {
    if (bLevel.pHand.length >= 8) { toast('Max 8 cards per hand'); return; }
    bLevel.pHand.push(clone(dCard));
    renderBuilderHands();
    markBuilderDirty();
  };
  document.getElementById('dAddC').onclick = () => {
    if (bLevel.cHand.length >= 8) { toast('Max 8 cards per hand'); return; }
    bLevel.cHand.push(clone(dCard));
    renderBuilderHands();
    markBuilderDirty();
  };
  document.getElementById('dUpdate').onclick = () => {
    if (!dEditRef) return;
    const arr = dEditRef.side === 'P' ? bLevel.pHand : bLevel.cHand;
    arr[dEditRef.idx] = clone(dCard);
    dEditRef = null;
    syncDesignerInputsFromCard();
    renderBuilderHands();
    markBuilderDirty();
  };
  document.getElementById('dCancelEdit').onclick = () => {
    dEditRef = null;
    syncDesignerInputsFromCard();
    renderBuilderHands();
  };

  document.getElementById('bClearBoard').onclick = () => {
    bLevel.starter = Array(CELLS).fill(-1);
    renderBuilderMiniGrid();
    markBuilderDirty();
  };
  document.getElementById('bAddP').onclick = () => { bLevel.turnSeq.push('P'); renderBuilderSeq(); markBuilderDirty(); };
  document.getElementById('bAddC').onclick = () => { bLevel.turnSeq.push('C'); renderBuilderSeq(); markBuilderDirty(); };
  document.getElementById('bBackSeq').onclick = () => { bLevel.turnSeq.pop(); renderBuilderSeq(); markBuilderDirty(); };
  document.getElementById('bClearSeq').onclick = () => { bLevel.turnSeq = []; renderBuilderSeq(); markBuilderDirty(); };
  document.getElementById('bPatAlt').onclick = () => {
    const seq = [];
    let p = bLevel.pHand.length, c = bLevel.cHand.length;
    while (p > 0 || c > 0) {
      if (p > 0) { seq.push('P'); p--; }
      if (c > 0) { seq.push('C'); c--; }
    }
    bLevel.turnSeq = seq;
    renderBuilderSeq();
    markBuilderDirty();
  };
  document.getElementById('bPatSnake').onclick = () => {
    const seq = [];
    let p = bLevel.pHand.length, c = bLevel.cHand.length;
    if (p > 0) { seq.push('P'); p--; }
    let turn = 'C';
    while (p > 0 || c > 0) {
      for (let k = 0; k < 2; k++) {
        if (turn === 'C' && c > 0) { seq.push('C'); c--; }
        else if (turn === 'P' && p > 0) { seq.push('P'); p--; }
      }
      turn = turn === 'C' ? 'P' : 'C';
    }
    bLevel.turnSeq = seq;
    renderBuilderSeq();
    markBuilderDirty();
  };

  document.getElementById('bToggleJson').onclick = () => {
    const w = document.getElementById('bJsonWrap');
    const open = w.style.display === 'none';
    w.style.display = open ? 'flex' : 'none';
    document.getElementById('bToggleJson').textContent = open ? 'Hide JSON' : 'Show JSON';
  };
  document.getElementById('bExportJson').onclick = () => {
    copyText(document.getElementById('bJsonTa').value);
    toast('Copied Compact Level JSON');
  };
  document.getElementById('bImportJson').onclick = () => {
    try {
      const parsed = JSON.parse(document.getElementById('bJsonTa').value);
      bLevel = decodeLevel(parsed, bEditingIdx >= 0 ? bEditingIdx : getCampaign().length);
      dEditRef = null;
      syncDesignerInputsFromCard();
      renderBuilderAll();
      markBuilderDirty();
      toast('Imported level into Builder');
    } catch (err) {
      toast('Invalid JSON: ' + err.message);
    }
  };

  document.getElementById('bVerify').onclick = () => verifyBuilderLevel();
  document.getElementById('bExactVerify').onclick = () => verifyBuilderLevelUnbounded();
  document.getElementById('bCancelExactVerify').onclick = () => cancelExactVerification();

  document.getElementById('bSolFirst').onclick = () => { if (bSolution) { bSolution.stepIdx = 0; renderBuilderSolution(); } };
  document.getElementById('bSolPrev').onclick = () => { if (bSolution && bSolution.stepIdx > 0) { bSolution.stepIdx--; renderBuilderSolution(); } };
  document.getElementById('bSolNext').onclick = () => { if (bSolution && bSolution.stepIdx < bSolution.steps.length) { bSolution.stepIdx++; renderBuilderSolution(); } };
  document.getElementById('bSolLast').onclick = () => { if (bSolution) { bSolution.stepIdx = bSolution.steps.length; renderBuilderSolution(); } };
  document.getElementById('bSolHide').onclick = () => { document.getElementById('bSolPanel').style.display = 'none'; };
  document.getElementById('bSolCopy').onclick = () => {
    if (!bSolution) return;
    const lines = bSolution.steps.map((st, i) =>
      `${i + 1}. ${st.who === 'P' ? 'YOU' : 'CPU'} ${COLORS[st.card.color].name} (${CARD_RULES[st.card.rule].short(st.card)}) @ ${COORDS[st.cell]} [${fmtSigned(st.pts)}] -> ${st.pTotal}:${st.cTotal}`
    );
    copyText(`Optimal Line (${fmtSigned(bSolution.res.valueForP)}):\n` + lines.join('\n'));
    toast('Copied optimal line');
  };

  function saveBuilderLevel(asNew) {
    const err = validateBuilderLevel(bLevel);
    const msgEl = document.getElementById('bMsg');
    if (err) {
      msgEl.style.display = 'block';
      msgEl.className = 'val-pill bad';
      msgEl.textContent = err;
      return;
    }
    const saved = clone(bLevel);
    if (!saved.name.trim()) saved.name = `Level ${getCampaign().length + 1}`;
    let targetIdx;
    if (asNew || bEditingIdx < 0 || bEditingIdx >= getCampaign().length) {
      if (getCampaign().some(lv => lv.id === saved.id)) {
        saved.id = 'lvl_' + Math.random().toString(36).slice(2, 7);
      }
      getCampaign().push(saved);
      targetIdx = getCampaign().length - 1;
    } else {
      getCampaign()[bEditingIdx] = saved;
      targetIdx = bEditingIdx;
    }
    saveCampaign();
    clearBuilderDraft();
    cancelExactVerification();
    bOriginalHash = levelHash(saved);
    document.getElementById('builderModal').classList.remove('open');
    loadLevelByIndex(targetIdx);
    toast(asNew ? `Added "${saved.name}" as Level ${targetIdx + 1}` : `Saved "${saved.name}"`);
  }

  document.getElementById('bSaveSlot').onclick = () => saveBuilderLevel(false);
  document.getElementById('bSaveNew').onclick = () => saveBuilderLevel(true);

  window.addEventListener('beforeunload', (e) => {
    if (!bDirty) return;
    saveBuilderDraft();
    e.preventDefault();
    e.returnValue = '';
  });



  return {
    openBuilderForIndex,
    openBuilderForNew,
    closeBuilderModal,
    validateBuilderLevel
  };
}

export default createLevelBuilder;

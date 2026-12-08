import {openRequestBuilder} from './request-builder-ui.js?v=123';
import {maintenanceForSelection} from './model.js';
import { filterRows, pageRows, validateSnapshot } from './model.js';

const formatCount = value => value.toLocaleString('zh-CN');
const clean = value => String(value ?? '').normalize('NFKC').trim().toLocaleLowerCase('zh-CN');
const category = row => [row.l1, row.l2].filter(Boolean).join(' / ');
const indicatorIds = row => String(row.dsInterfaceId ?? '').split(/[、,，;；\s]+/u).filter(Boolean);
const parameterLabels = { time: '时间型入参', enum: '枚举型入参', custom: '自定义入参', output: '出参项' };
const parameterKinds = row => {
  const labels = Object.entries(parameterLabels).filter(([key]) => row.params?.[key]?.length).map(([, label]) => label);
  return labels.length ? labels : ['无参数'];
};

const columns = [
  { key: 'key', label: '指标编码', kind: 'text', value: row => row.key },
  { key: 'dsInterfaceId', label: 'DS接口ID', kind: 'text', value: row => row.dsInterfaceId, tokens: indicatorIds },
  { key: 'name', label: '指标名称', kind: 'text', value: row => row.name },
  { key: 'category', label: '指标分类', kind: 'facet', value: category, group: row => row.l1 || '未分类', option: row => row.l2 || '仅一级分类' },
  { key: 'type', label: '指标类型', kind: 'facet', value: row => row.type },
  { key: 'frequency', label: '频率', kind: 'facet', value: row => row.frequency },
  { key: 'status', label: '状态', kind: 'facet', value: row => row.status },
  { key: 'isRealtime', label: '是否支持实时', kind: 'facet', value: row => realtimeLabel(row.isRealtime) },
];

function realtimeLabel(value) {
  return value === '是' || value === '否' ? value : '未标注';
}

const extraFields = [
  { key: 'apiName', label: '所属 API 名称', kind: 'facet', value: row => row.apiName, description: '按指标所属接口筛选' },
  { key: 'unit', label: '单位', kind: 'facet', value: row => row.unit, description: '按公开的单位描述筛选' },
  { key: 'parameterKind', label: '参数类型', kind: 'facet', values: parameterKinds, description: '筛选含指定入参或出参类型的指标' },
];
const allFilters = [...columns, ...extraFields];
const categoryColumn = columns.find(column => column.key === 'category');
const moreGroups = [
  { label: '编码与名称', fields: ['key', 'dsInterfaceId', 'name'] },
  { label: '指标属性', fields: ['type', 'frequency', 'status', 'isRealtime'] },
  { label: '接口与参数', fields: extraFields.map(column => column.key) },
].map(group => ({
  label: group.label,
  columns: group.fields.map(key => allFilters.find(column => column.key === key)),
}));

function facetValues(column, row) {
  return column.values?.(row) ?? [String(column.value(row) ?? '')];
}

function filterColumns(rows, conditions, except) {
  const active = allFilters.filter(column => column.key !== except && conditions.has(column.key));
  return rows.filter(row => active.every(column => {
    const condition = conditions.get(column.key);
    if (column.kind === 'facet') return facetValues(column, row).some(value => condition.values.has(value));
    const query = clean(condition.text);
    if (condition.mode === 'contains') return clean(column.value(row)).includes(query);
    const values = column.tokens ? column.tokens(row) : [column.value(row)];
    return values.some(value => clean(value) === query);
  }));
}

function facetOptions(rows, baseRows, column, conditions) {
  const options = new Map();
  const selected = conditions.get(column.key)?.values ?? new Set();
  for (const row of rows) {
    for (const value of facetValues(column, row)) {
      if (!options.has(value)) {
        options.set(value, {
          value,
          label: (column.option ? column.option(row) : value) || '空值',
          group: column.group?.(row) ?? '',
          count: 0,
        });
      }
    }
  }
  for (const row of filterColumns(baseRows, conditions, column.key)) {
    for (const value of facetValues(column, row)) options.get(value).count++;
  }
  return [...options.values()]
    .filter(option => column.key === 'category' || option.count > 0 || selected.has(option.value))
    .sort((a, b) => a.group.localeCompare(b.group, 'zh-CN') || a.label.localeCompare(b.label, 'zh-CN'));
}

function selectedCategoryGroup(rows, condition) {
  const selected = rows.filter(row => condition.values.has(category(row)));
  const [first, ...rest] = selected;
  if (!first?.l1 || rest.some(row => row.l1 !== first.l1)) return '';
  const complete = rows.filter(row => row.l1 === first.l1).every(row => condition.values.has(category(row)));
  return complete ? first.l1 : '';
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(className, text) {
  const node = element('button', className, text);
  node.type = 'button';
  return node;
}

function checkbox() {
  const control = element('input');
  control.type = 'checkbox';
  return control;
}

function attachColumnFilters({ getRows, getBaseRows, onChange }) {
  const applied = new Map();
  const panel = document.querySelector('#columnFilterPanel');
  const panelTitle = panel.querySelector('h2');
  const form = panel.querySelector('form');
  const content = panel.querySelector('.filter-panel-body');
  const clearColumn = panel.querySelector('#clearColumnFilter');
  const chipBar = document.querySelector('#columnFilterBar');
  const chips = document.querySelector('#columnFilterChips');
  const count = document.querySelector('#columnFilterCount');
  const categoryButton = document.querySelector('#categoryFilter');
  const moreButton = document.querySelector('#moreFilters');
  const panelActions = panel.querySelector('.filter-panel-actions');
  const cancel = panel.querySelector('#cancelColumnFilter');
  let editor;

  function dismiss(restoreFocus = false) {
    if (!editor) return;
    const anchor = editor.anchor;
    editor = undefined;
    panel.hidden = true;
    anchor.setAttribute('aria-expanded', 'false');
    if (restoreFocus) anchor.focus({ preventScroll: true });
  }

  function positionPanel() {
    if (!editor) return;
    const padding = 12;
    const anchor = editor.anchor.getBoundingClientRect();
    if (anchor.bottom < 0 || anchor.top > innerHeight) {
      dismiss();
      return;
    }
    panel.style.left = Math.max(padding, Math.min(anchor.left, innerWidth - panel.offsetWidth - padding)) + 'px';
    const below = anchor.bottom + 8;
    const roomBelow = innerHeight - below - padding;
    const roomAbove = anchor.top - padding - 8;
    const placeAbove = roomBelow < 280 && roomAbove > roomBelow;
    panel.style.maxHeight = Math.max(200, placeAbove ? roomAbove : roomBelow) + 'px';
    panel.style.top = Math.max(padding, placeAbove ? anchor.top - panel.offsetHeight - 8 : below) + 'px';
  }

  function renderTextEditor(column, previous) {
    const input = element('input', 'filter-text-input');
    input.type = 'search';
    input.placeholder = '输入' + column.label;
    input.setAttribute('aria-label', column.label + '筛选文本');
    input.value = previous?.text ?? '';
    const mode = element('select');
    mode.setAttribute('aria-label', '匹配方式');
    mode.append(new Option('包含', 'contains'), new Option('精确匹配', 'exact'));
    mode.value = previous?.mode ?? 'contains';
    const controls = element('div', 'text-filter-controls');
    controls.append(mode, input);
    content.append(controls);
    editor.value = () => ({ text: input.value.trim(), mode: mode.value });
    editor.clear = () => { input.value = ''; input.focus(); };
    return input;
  }

  function renderFacetEditor(column, previous) {
    const picked = new Set(previous?.values);
    const options = facetOptions(getRows(), getBaseRows(), column, applied);
    const query = element('input', 'facet-search');
    query.type = 'search';
    query.placeholder = '搜索' + column.label + '选项';
    query.setAttribute('aria-label', query.placeholder);
    query.hidden = options.length <= 6 && column.key !== 'category';
    const list = element('div', 'facet-options');
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', column.label + '可选值');
    const label = element('p', 'facet-selection');
    label.setAttribute('aria-live', 'polite');
    content.append(query, list, label);

    function draw() {
      const search = clean(query.value);
      const shown = options.filter(option => !search || clean(option.group + ' ' + option.label).includes(search));
      list.replaceChildren();
      const controls = [];
      const bulk = [];
      function sync() {
        for (const { control, value } of controls) control.checked = picked.has(value);
        for (const { control, values } of bulk) {
          const checked = values.filter(value => picked.has(value)).length;
          control.checked = checked > 0 && checked === values.length;
          control.indeterminate = checked > 0 && checked < values.length;
        }
        label.textContent = picked.size ? '选中 ' + formatCount(picked.size) + ' 项' : '全部值';
      }
      function addBulk(text, items, className) {
        const control = checkbox();
        const values = items.map(option => option.value);
        const row = element('label', className);
        row.append(control, element('span', '', text));
        list.append(row);
        bulk.push({ control, values });
        control.onchange = () => {
          for (const value of values) {
            if (control.checked) picked.add(value);
            else picked.delete(value);
          }
          sync();
        };
      }
      if (shown.length > 1 && (column.key === 'category' || !query.hidden)) {
        addBulk(search ? '全选搜索结果' : '全选当前选项', shown, 'facet-choose-all');
      }
      const groups = new Map();
      for (const option of shown) {
        if (!groups.has(option.group)) groups.set(option.group, []);
        groups.get(option.group).push(option);
      }
      for (const [group, items] of groups) {
        if (group) addBulk(group, items, 'facet-group');
        for (const option of items) {
          const control = checkbox();
          const labelText = element('span', 'facet-option-text', option.label);
          const amount = element('span', 'facet-count', formatCount(option.count));
          amount.setAttribute('aria-label', option.count + ' 条');
          const row = element('label', group ? 'facet-option nested' : 'facet-option');
          row.append(control, labelText, amount);
          list.append(row);
          controls.push({ control, value: option.value });
          control.onchange = () => {
            if (control.checked) picked.add(option.value);
            else picked.delete(option.value);
            sync();
          };
        }
      }
      if (!shown.length) list.append(element('p', 'facet-empty', '没有匹配的选项'));
      sync();
    }
    query.oninput = draw;
    editor.value = () => ({ values: new Set(picked) });
    editor.clear = () => { picked.clear(); query.value = ''; draw(); };
    draw();
    return query.hidden ? list.querySelector('input') || clearColumn : query;
  }

  function open(column, anchor) {
    if (editor?.anchor === anchor && editor.column === column) return dismiss(true);
    dismiss();
    editor = { column, anchor };
    panelTitle.textContent = '筛选' + column.label;
    content.replaceChildren();
    panel.classList.toggle('show-field-list', false);
    panel.hidden = false;
    panelActions.hidden = false;
    cancel.textContent = anchor === moreButton ? '返回' : '取消';
    anchor.setAttribute('aria-expanded', 'true');
    const previous = applied.get(column.key);
    const focus = column.kind === 'text' ? renderTextEditor(column, previous) : renderFacetEditor(column, previous);
    positionPanel();
    if (!panel.hidden) focus.focus({ preventScroll: true });
  }

  function openMore() {
    if (editor?.anchor === moreButton && !editor.column) return dismiss(true);
    dismiss();
    editor = { anchor: moreButton };
    panelTitle.textContent = '更多筛选';
    content.replaceChildren();
    panel.classList.toggle('show-field-list', true);
    panelActions.hidden = true;
    panel.hidden = false;
    moreButton.setAttribute('aria-expanded', 'true');
    for (const group of moreGroups) {
      const section = element('section', 'more-filter-group');
      section.setAttribute('aria-label', group.label);
      section.append(element('h3', '', group.label));
      for (const column of group.columns) {
        const choice = button('more-filter-option');
        choice.setAttribute('data-filter-key', column.key);
        const copy = element('span', 'more-filter-option-copy');
        copy.append(element('strong', '', column.label));
        if (column.description) copy.append(element('small', '', column.description));
        const selected = applied.get(column.key);
        const label = selected?.values ? '已选 ' + selected.values.size + ' 项' : selected ? '已设置' : '选择';
        choice.append(copy, element('span', 'more-filter-action', label));
        choice.onclick = () => open(column, moreButton);
        section.append(choice);
      }
      content.append(section);
    }
    positionPanel();
    if (!panel.hidden) content.querySelector('button').focus({ preventScroll: true });
  }
  moreButton.onclick = openMore;

  categoryButton.onclick = () => open(categoryColumn, categoryButton);

  document.addEventListener('pointerdown', event => {
    if (editor && !panel.contains(event.target) && !editor.anchor.contains(event.target)) dismiss();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && editor) {
      event.preventDefault();
      dismiss(true);
    }
  });
  window.addEventListener('resize', positionPanel);
  window.addEventListener('scroll', positionPanel, { passive: true });
  cancel.onclick = () => editor?.anchor === moreButton && editor.column ? openMore() : dismiss(true);
  panel.querySelector('#closeColumnFilter').onclick = () => dismiss(true);
  clearColumn.onclick = () => editor?.clear?.();
  form.onsubmit = event => {
    event.preventDefault();
    if (!editor?.column) return;
    const { column } = editor;
    const value = editor.value();
    const hasValue = column.kind === 'text' ? Boolean(value.text) : value.values.size > 0;
    if (hasValue) applied.set(column.key, value);
    else applied.delete(column.key);
    dismiss(true);
    onChange();
  };

  function refresh(total) {
    chips.replaceChildren();
    const categoryFilter = applied.get('category');
    categoryButton.classList.toggle('advanced-active', Boolean(categoryFilter));
    categoryButton.textContent = categoryFilter ? '指标分类 · ' + categoryFilter.values.size : '指标分类';
    const advanced = applied.size - Number(Boolean(categoryFilter));
    moreButton.textContent = advanced ? '更多筛选 · ' + advanced : '更多筛选';
    moreButton.classList.toggle('advanced-active', advanced > 0);
    for (const column of allFilters) {
      const condition = applied.get(column.key);
      if (!condition) continue;
      const values = column.kind === 'text' ? [] : [...condition.values];
      const number = values.length;
      let detail = (values[0] || '空值') + (number > 1 ? ' 等 ' + number + ' 项' : '');
      if (column.kind === 'text') detail = (condition.mode === 'exact' ? '等于 ' : '包含 ') + condition.text;
      if (column.key === 'category') detail = selectedCategoryGroup(getRows(), condition) || detail;
      const chip = button('column-chip', '');
      chip.setAttribute('aria-label', '移除' + column.label + '筛选');
      chip.title = column.label + '：' + (values.length ? values.map(value => value || '空值').join('、') : detail);
      chip.append(element('span', 'column-chip-key', column.label), element('span', 'column-chip-value', detail), element('span', 'column-chip-remove', '×'));
      chip.onclick = () => { applied.delete(column.key); dismiss(); onChange(); (column.key === 'category' ? categoryButton : moreButton).focus({ preventScroll: true }); };
      chips.append(chip);
    }
    chipBar.hidden = applied.size === 0;
    count.textContent = formatCount(total) + ' 条结果';
  }

  return {
    filter: rows => filterColumns(rows, applied),
    clear() { applied.clear(); dismiss(); },
    dismiss,
    refresh,
  };
}

const $ = (s) => document.querySelector(s);
const selectedKeys=new Set();
const state = { snapshot: null, domains: [], page: 1, size: 50, request: 0, detail: null, group: 'time' };
const names = { time: '时间型入参', enum: '枚举型入参', custom: '自定义入参', output: '出参项' };
function textCell(row, value, cls = '') { const cell = document.createElement('td'); cell.textContent = value || '—'; cell.className = cls; row.append(cell); return cell; }
const columnFilters = attachColumnFilters({
  getRows: () => state.snapshot?.libraryRows || [],
  getBaseRows: () => filterRows(state.snapshot?.libraryRows || [], { query: $('#search').value }),
  onChange: () => { state.page = 1; render(); },
});
function render() {
  const all = columnFilters.filter(filterRows(state.snapshot?.libraryRows || [], { query: $('#search').value }));
  columnFilters.refresh(all.length);
  const page = pageRows(all, state.page, state.size); state.page = page.page;
  $('#rows').replaceChildren();
  for (const item of page.rows) {
    const row = document.createElement('tr');row.classList.toggle('selected-row',selectedKeys.has(item.key));const cellCheck=textCell(row,'','check-cell'),check=document.createElement('input');check.type='checkbox';check.checked=selectedKeys.has(item.key);check.setAttribute('aria-label','选择'+item.name);check.onchange=()=>{check.checked?selectedKeys.add(item.key):selectedKeys.delete(item.key);render();};cellCheck.replaceChildren(check); textCell(row, item.key, 'code'); textCell(row, item.dsInterfaceId, 'code'); textCell(row, item.name, 'indicator-name'); textCell(row, [item.l1, item.l2].filter(Boolean).join(' / ')); textCell(row, item.type); textCell(row, item.frequency);
    const cell = textCell(row, ''); cell.replaceChildren(); const badge = document.createElement('span'); badge.className = `badge ${item.status === '有效' ? 'active' : 'inactive'}`; badge.textContent = item.status || '—'; cell.append(badge);
    const realtime = realtimeLabel(item.isRealtime);
    const realtimeCell = textCell(row, '', 'realtime-cell');
    const realtimeBadge = document.createElement('span');
    realtimeBadge.className = 'badge ' + (realtime === '是' ? 'active' : 'realtime-neutral');
    realtimeBadge.textContent = realtime; realtimeCell.replaceChildren(realtimeBadge);
    const action = textCell(row, ''); action.replaceChildren(); const button = document.createElement('button'); button.className = 'text-button'; button.textContent = '查看明细'; button.setAttribute('aria-label', `查看${item.name}明细`); button.onclick = () => openDetail(item); action.append(button); $('#rows').append(row);
  }
  if (state.snapshot && all.length === 0) {
    const row = document.createElement('tr');
    const cell = textCell(row, '没有符合条件的指标', 'filter-empty-row');
    cell.colSpan = 10;
    const reset = document.createElement('button');
    reset.className = 'text-button'; reset.textContent = '清空筛选';
    reset.onclick = resetFilters; cell.append(reset); $('#rows').append(row);
  }
  const n=page.rows.filter(r=>selectedKeys.has(r.key)).length;$('#selectPage').checked=page.rows.length>0&&n===page.rows.length;$('#selectPage').indeterminate=n>0&&n<page.rows.length;$('#selectPage').onchange=e=>{page.rows.forEach(r=>e.target.checked?selectedKeys.add(r.key):selectedKeys.delete(r.key));render();};updateActions(all);
  $('#resultCount').textContent = `共 ${all.length.toLocaleString('zh-CN')} 条${all.length ? `，当前 ${page.start + 1}–${page.start + page.rows.length} 条` : ''}`;
  $('#pageLabel').textContent = `${page.page} / ${page.pages}`; $('#prev').disabled = page.page <= 1; $('#next').disabled = page.page >= page.pages;
  $('#message').textContent = '';
}
function date(value) { return value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—'; }
async function loadDomain() {
  const request = ++state.request, domain = state.domains.find(d => d.domainId === $('#domainSelect').value);
  selectedKeys.clear(); state.snapshot = null; resetFilters();
  $('#domainName').textContent = domain.domainName; $('#version').textContent = domain.archiveId; $('#counts').textContent = ''; $('#publishedAt').textContent = ''; $('#message').textContent = '正在加载公开快照…';
  try {
    const response = await fetch(`./snapshots/${encodeURIComponent(domain.domainId)}.json`); if (!response.ok) throw new Error('公开快照读取失败');
    const snapshot = await response.json(); validateSnapshot(snapshot, domain);
    if (request !== state.request) return;
    state.snapshot = snapshot; render();
    const p = snapshot.publication; $('#counts').textContent = `${p.totalCount.toLocaleString('zh-CN')} 个指标 · 有效 ${p.effectiveCount} · 已废弃 ${p.deprecatedCount}`; $('#publishedAt').textContent = `公开时间 ${date(p.publishedAt)}`;
  } catch { if (request === state.request) $('#message').textContent = '公开快照加载失败。请刷新后重试；不会改用工作版或其他存档。'; }
}
function openDetail(item) {
  state.detail = item; state.group = 'time'; $('#detailName').textContent = item.name; $('#detailCode').textContent = item.key;
  const entries = [['指标编码', item.key], ['DS接口ID（ds_interface_id）', item.dsInterfaceId], ['所属API名称（api_name）', item.apiName], ['指标分类', [item.l1, item.l2].filter(Boolean).join(' / ')], ['指标类型', item.type], ['单位描述', item.unit], ['指标频率', item.frequency], ['是否支持实时', item.isRealtime], ['指标状态', item.status]];
  $('#detailSummary').replaceChildren();
  for (const [label, value] of entries) { const div = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = label; dd.textContent = value === '' || value == null ? '—' : String(value); div.append(dt, dd); $('#detailSummary').append(div); }
  $('#detailSynonyms').textContent = Array.isArray(item.synonyms) ? item.synonyms.join('，') : item.synonyms || '—'; $('#detailDescription').textContent = item.description || '—'; renderParams(); $('#detailDialog').showModal();
}
function renderParams() {
  for (const tab of document.querySelectorAll('[data-param]')) { const selected = tab.dataset.param === state.group; tab.setAttribute('aria-selected', String(selected)); tab.tabIndex = selected ? 0 : -1; }
  const p = state.detail?.params?.[state.group] || []; $('#detailJson').textContent = p.length ? JSON.stringify(p, null, 2) : `无${names[state.group]}`; $('#detailJson').setAttribute('aria-labelledby', `tab-${state.group}`);
}
$('#closeDetail').onclick = () => $('#detailDialog').close();
document.querySelectorAll('[data-param]').forEach((tab, index, tabs) => {
  tab.onclick = () => { state.group = tab.dataset.param; renderParams(); };
  tab.onkeydown = (event) => { const move = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0; if (!move) return; event.preventDefault(); const next = tabs[(index + move + tabs.length) % tabs.length]; next.click(); next.focus(); };
});
function resetFilters() { $('#search').value = ''; columnFilters.clear(); state.page = 1; render(); }
$('#search').oninput = () => { columnFilters.dismiss(); state.page = 1; render(); };
$('#reset').onclick = resetFilters;
$('#prev').onclick = () => { state.page--; render(); }; $('#next').onclick = () => { state.page++; render(); }; $('#pageSize').onchange = () => { state.size = Number($('#pageSize').value); state.page = 1; render(); };
$('#domainSelect').onchange = loadDomain;
try {
  const response = await fetch('./snapshots/manifest.json'); if (!response.ok) throw new Error('manifest');
  const manifest = await response.json(); state.domains = manifest.domains;
  if (!Array.isArray(state.domains) || !state.domains.length) throw new Error('no publications');
  $('#domainSelect').replaceChildren(...state.domains.map(d => new Option(d.domainName, d.domainId))); $('#domainSelect').disabled = false; await loadDomain();
} catch { $('#message').textContent = '当前没有可读取的公开版本，请稍后重试。'; }

function updateActions(filteredRows){const total=state.snapshot?.libraryRows.length||0,n=selectedKeys.size;const hidden = n - filteredRows.filter(row => selectedKeys.has(row.key)).length;
$('#selectionSummary').textContent = n ? '已选择 ' + n + ' 项' + (hidden ? ' · ' + hidden + ' 项在筛选结果外' : '（跨页保留）') : '未选择指标';$('#clearSelected').hidden=!n;$('#generateRequests').disabled=!n;$('#exportMaintenance').disabled=!total||!state.snapshot?.maintenance;$('#exportMaintenance').textContent=n?'导出所选参数维护表（'+n+'）':'导出全部参数维护表（'+total+'）';$('#exportScope').textContent=n?'仅导出所选指标的冻结来源；临时请求参数不影响导出':'导出当前范式全部公开指标的冻结来源，搜索筛选不改变范围';}
function openRequests(keys){const snapshot=state.snapshot;if(!snapshot||!keys.length)return;const current=()=>({source:'公开版本 '+snapshot.publication.archiveId,domainId:snapshot.publication.domainId,indicators:snapshot.libraryRows.filter(r=>keys.includes(r.key)).map(r=>({...r,domainId:snapshot.publication.domainId,dsIds:String(r.dsInterfaceId||'').split(/[、,;\n]/).map(s=>s.trim()).filter(Boolean)}))});openRequestBuilder(current);}
$('#generateRequests').onclick=()=>openRequests([...selectedKeys]);$('#clearSelected').onclick=()=>{selectedKeys.clear();render();};$('#detailGenerate').onclick=()=>{const key=state.detail.key;$('#detailDialog').close();openRequests([key]);};
$('#exportMaintenance').onclick=()=>{try{const data=maintenanceForSelection(state.snapshot,[...selectedKeys]);const bytes=window.IndicatorExport.createUnifiedIndicatorWorkbookBytes(data),blob=new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download=state.snapshot.publication.archiveId+'_'+(selectedKeys.size?'所选':'全部')+'_统一参数维护表.xlsx';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);$('#message').textContent='已导出 '+data.indicators.length+' 个来源指标、'+data.parameters.length+' 项参数；数据来自所选公开存档。';}catch(e){$('#message').textContent='导出失败：'+e.message;}};

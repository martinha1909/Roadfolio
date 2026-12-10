import { atlasClient, AtlasRequestError, newAtlasId } from './atlas-client';
import { driveCoverage, driveStatistics, isDriveMonth, mergeDriveRanges, type DriveOnRoad } from './drive-history';
import { selectionRanges, type RoadReference, type RoadSelection } from './road-selection';

export function populateDriveMonths(input: HTMLSelectElement) {
  const format = new Intl.DateTimeFormat(undefined, { calendar: 'gregory', timeZone: 'UTC', month: 'long' });
  for (let month = 1; month <= 12; month++) {
    input.add(new Option(format.format(Date.UTC(2024, month - 1)), String(month).padStart(2, '0')));
  }
}

export function initDriveHistory(
  panel: HTMLElement,
  run: (action: () => Promise<void>) => Promise<void>,
  message: (text: string) => void,
  onLoad: () => void,
  onEdit: () => void,
) {
  const add = panel.querySelector<HTMLButtonElement>('#drive-add')!;
  const retry = panel.querySelector<HTMLButtonElement>('#drive-retry')!;
  const summary = panel.querySelector<HTMLElement>('#drive-summary')!;
  const count = panel.querySelector<HTMLElement>('#drive-count')!;
  const last = panel.querySelector<HTMLElement>('#drive-last')!;
  const toggle = panel.querySelector<HTMLButtonElement>('#drive-history-toggle')!;
  const list = panel.querySelector<HTMLUListElement>('#drive-list')!;
  const newRow = panel.querySelector<HTMLElement>('#drive-new')!;
  const form = panel.querySelector<HTMLFormElement>('#drive-date-form')!;
  const monthInput = panel.querySelector<HTMLSelectElement>('#drive-month')!;
  const yearInput = panel.querySelector<HTMLInputElement>('#drive-year')!;
  const dateFields = panel.querySelector<HTMLElement>('#drive-month-fields')!;
  const unknown = panel.querySelector<HTMLInputElement>('#drive-date-unknown')!;
  const save = panel.querySelector<HTMLButtonElement>('#drive-save')!;
  const numberFormat = new Intl.NumberFormat();
  populateDriveMonths(monthInput);

  let road: RoadReference | undefined;
  let pending: AbortController | undefined;
  let records: DriveOnRoad[] | undefined;
  let error = '';
  let selection: RoadSelection | undefined;
  let selectionKey = '';
  let edit: { id: string; record?: DriveOnRoad; initial: string | null } | undefined;

  function showHistory(visible: boolean) {
    toggle.setAttribute('aria-expanded', String(visible));
    list.hidden = !visible;
  }

  function pickedMonth() {
    return unknown.checked ? null : `${yearInput.value.padStart(4, '0')}-${monthInput.value}`;
  }

  function updateDateFields() {
    dateFields.hidden = monthInput.disabled = yearInput.disabled = unknown.checked;
  }

  function render() {
    add.disabled = !records || !selection || !!edit;
    retry.hidden = !error || !!pending;
    if (!records || !selection) {
      count.textContent = last.textContent = '—';
      count.removeAttribute('aria-label');
      summary.textContent = error || (pending ? 'Loading drive history…' : 'Select a road stretch to see its drives.');
      toggle.disabled = true;
      showHistory(false);
      return;
    }
    const ranges = selectionRanges(selection);
    const shown = [...records].sort((a, b) => (b.month ?? '').localeCompare(a.month ?? '') || a.id.localeCompare(b.id))
      .flatMap(record => {
        const coverage = driveCoverage(record, ranges, 'routeRanges' in selection!);
        return coverage ? [{ record, coverage }] : [];
      });
    const { count: times, minimum, month } = driveStatistics(records, selection);
    const visits = numberFormat.format(times);
    count.textContent = minimum ? `${visits}+` : visits;
    if (minimum) count.setAttribute('aria-label', `At least ${visits}`);
    else count.removeAttribute('aria-label');
    last.textContent = formatDriveMonth(month);
    summary.textContent = error;
    toggle.disabled = !shown.length || !!edit;
    if (!shown.length) showHistory(false);
    const rows = shown.map(({ record, coverage }) => {
      const row = document.createElement('li');
      const text = document.createElement('div');
      const label = record.month ? formatDriveMonth(record.month) : 'Date not recorded';
      if (record.month) {
        const time = document.createElement('time');
        time.dateTime = record.month;
        time.textContent = label;
        text.append(time);
      } else {
        const undated = document.createElement('strong');
        undated.textContent = label;
        text.append(undated);
      }
      if (record.inferred) {
        const inferred = document.createElement('small');
        inferred.textContent = 'Inferred from rating';
        text.append(inferred);
      }
      if (coverage !== 'full') {
        const scope = document.createElement('small');
        scope.textContent = coverage === 'partial' ? 'Part of this stretch' : 'Earlier road geometry';
        text.append(scope);
      }
      const buttons = document.createElement('div');
      buttons.className = 'drive-row-actions';
      const editButton = document.createElement('button');
      editButton.type = 'button';
      editButton.textContent = 'Edit';
      editButton.setAttribute('aria-label', record.month ? `Edit drive from ${label}` : 'Edit undated drive');
      editButton.disabled = !!edit;
      editButton.addEventListener('click', () => startEdit(record));
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', record.month ? `Remove drive from ${label}` : 'Remove undated drive');
      remove.disabled = !!edit;
      remove.addEventListener('click', () => {
        if (!window.confirm(record.month ? `Remove this drive from ${label}?` : 'Remove this undated drive?')) return;
        void mutate(async () => {
          await atlasClient.removeDrive(record);
          records = records?.filter(drive => drive.id !== record.id);
          message('Drive removed.');
        });
      });
      buttons.append(editButton, remove);
      row.append(text, buttons);
      if (edit?.id === record.id) row.append(form);
      return row;
    });
    list.replaceChildren(...rows);
  }

  function startEdit(record?: DriveOnRoad) {
    if (!selection || edit) return;
    const today = new Date();
    const currentMonth = `${String(today.getFullYear()).padStart(4, '0')}-${String(today.getMonth() + 1).padStart(2, '0')}`;
    const [year, month] = (record?.month ?? currentMonth).split('-');
    edit = { id: record?.id ?? newAtlasId(), record, initial: record ? record.month : currentMonth };
    yearInput.value = String(Number(year));
    monthInput.value = month;
    unknown.checked = edit.initial === null;
    updateDateFields();
    form.hidden = false;
    newRow.hidden = !!record;
    if (!record) newRow.append(form);
    save.textContent = record ? 'Save' : 'Save drive';
    onEdit();
    message('');
    render();
    (unknown.checked ? unknown : monthInput).focus({ preventScroll: true });
    form.scrollIntoView({ block: 'nearest' });
  }

  function cancel() {
    if (!edit) return;
    edit = undefined;
    form.hidden = true;
    newRow.hidden = true;
    newRow.append(form);
    if (records && selection) render();
  }

  async function load(selectInitial = true) {
    if (!road) return;
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    error = '';
    render();
    try {
      const loaded = await atlasClient.drives(road, controller.signal);
      if (controller.signal.aborted) return;
      records = loaded;
      if (selectInitial) onLoad();
    } catch (failure) {
      if (controller.signal.aborted) return;
      error = failure instanceof Error ? failure.message : 'Drive history is unavailable.';
    } finally {
      if (!controller.signal.aborted) {
        pending = undefined;
        render();
      }
    }
  }

  function mutate(action: () => Promise<void>) {
    return run(async () => {
      try {
        await action();
        render();
      } catch (failure) {
        if (failure instanceof AtlasRequestError && failure.status === 409) {
          cancel();
          await load();
        }
        throw failure;
      }
    });
  }

  add.addEventListener('click', () => startEdit());
  toggle.addEventListener('click', () => showHistory(list.hidden === true));
  unknown.addEventListener('change', updateDateFields);
  retry.addEventListener('click', () => void load());
  panel.querySelector('#drive-cancel')!.addEventListener('click', () => { cancel(); add.focus(); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!edit || !records || !road || !selection) return;
    const { id, record } = edit;
    const month = pickedMonth();
    if (!isDriveMonth(month)) {
      message('Enter a month and year or mark the date unknown.');
      return;
    }
    const reference = road;
    const selected = selection;
    void mutate(async () => {
      if (record) {
        const saved = await atlasClient.editDriveMonth(record, month);
        records = records!.map(drive => drive.id === saved.id ? { ...drive, ...saved } : drive);
      } else {
        const saved = await atlasClient.addDrive(id, { month, road: reference, selection: selected });
        records = [...records!.filter(drive => drive.id !== saved.id),
          { ...saved, ranges: mergeDriveRanges(selectionRanges(selected)), unmatched: false }];
      }
      cancel();
      showHistory(true);
      message(record ? 'Drive month updated.' : 'Drive recorded.');
    });
  });

  function close() {
    cancel();
    pending?.abort();
    pending = road = records = selection = undefined;
    selectionKey = error = '';
    newRow.append(form);
  }

  return {
    open(reference: RoadReference) {
      close();
      road = reference;
      showHistory(false);
      void load();
    },
    close, cancel,
    refresh: () => load(false),
    select(selected: RoadSelection | undefined) {
      const key = JSON.stringify(selected) ?? '';
      if (key === selectionKey) return;
      selectionKey = key;
      selection = selected;
      cancel();
      render();
    },
    get records(): readonly DriveOnRoad[] { return records ?? []; },
    get loadedRecords() { return records; },
    get editing() { return !!edit; },
    get dirty() { return !!edit && pickedMonth() !== edit.initial; },
  };
}

const driveMonthFormat = new Intl.DateTimeFormat(undefined, { calendar: 'gregory', timeZone: 'UTC', month: 'long', year: 'numeric' });

export function formatDriveMonth(month: string | null | undefined): string {
  return month === undefined ? '—' : month === null ? 'Not recorded' : driveMonthFormat.format(new Date(`${month}-01T00:00:00Z`));
}

import { atlasClient, AtlasRequestError, newAtlasId } from './atlas-client';
import { formatDriveMonth, populateDriveMonths } from './drive-history-editor';
import { driveCoverage, driveStatistics, isDriveMonth, type DriveOnRoad } from './drive-history';
import { positionRoadLines } from './geography';
import { addRatingOptions } from './rating-options';
import { roadLines, type Road } from './road';
import { maxBatchRatingStretches, maxRatingNoteLength, ratingLevels, type AtlasRatings, type RatingLevel } from './road-rating';
import { overlaps, roadRangeEpsilon, selectionRanges, type RoadReference, type RoadSelection } from './road-selection';

type Target = { road: Road; reference: RoadReference; selection: RoadSelection; drives?: readonly DriveOnRoad[] };

export function initRoadBatchEditor(
  panel: HTMLElement,
  callbacks: {
    run: (action: () => Promise<void>) => Promise<void>;
    message: (text: string) => void;
    redraw: () => void;
    saved: (ratings: AtlasRatings, message: string) => void;
    refreshRatings: () => Promise<void>;
    ratingsVersion: () => number | undefined;
    ratingState: (road: Road, selection: RoadSelection) => {
      rated: boolean; full: boolean; level?: RatingLevel; note: string | null;
    };
  },
) {
  const get = <T extends HTMLElement = HTMLElement>(id: string) => panel.querySelector<T>(`#${id}`)!;
  const form = get<HTMLFormElement>('road-batch');
  const list = get('batch-stretches');
  const summary = get('batch-count');
  const fields = get('batch-fields');
  const options = get('batch-rating-options');
  const ratingEdit = get<HTMLButtonElement>('batch-rating-edit');
  const noteEdit = get<HTMLButtonElement>('batch-note-edit');
  const historyToggle = get<HTMLButtonElement>('batch-history-toggle');
  const note = get<HTMLTextAreaElement>('batch-note');
  const addDrive = get<HTMLButtonElement>('batch-add-drive');
  const unknown = get<HTMLInputElement>('batch-unknown-date');
  const month = get<HTMLSelectElement>('batch-month');
  const year = get<HTMLInputElement>('batch-year');
  const apply = get<HTMLButtonElement>('batch-apply');
  const targets: (Target & { label: string; lines: ReturnType<typeof roadLines>; driveId: string })[] = [];
  let level: RatingLevel | undefined;
  let editingRating = false;
  let editingNote = false;
  let addingDrive = false;
  let showingHistory = false;
  let noteChanged = false;
  let driveIdsMonth: string | null | undefined;

  populateDriveMonths(month);
  note.maxLength = maxRatingNoteLength;

  function showEditor(button: HTMLButtonElement, container: HTMLElement, open: boolean, label = 'Edit') {
    button.setAttribute('aria-expanded', String(open));
    button.textContent = open ? 'Cancel' : label;
    container.hidden = !open;
  }

  function common<T>(values: T[], mixed: T): T {
    return values.length && values.every(value => value === values[0]) ? values[0] : mixed;
  }

  function updateFields() {
    const count = targets.length;
    const label = `${count} ${count === 1 ? 'stretch' : 'stretches'}`;
    summary.textContent = `${label} selected`;
    apply.textContent = `Apply to ${label}`;
    fields.hidden = get('batch-selection').hidden = count === 0;
    const ratings = targets.map(target => callbacks.ratingState(target.road, target.selection));
    const notesAllowed = !!level || ratings.every(rating => rating.full);
    const currentNote = common(ratings.map(rating => rating.note), null);
    const currentLevel = level ?? common(ratings.map(rating => rating.level), undefined);
    get('batch-rating-current').style.setProperty('--rating-color', currentLevel ? ratingLevels[currentLevel].color : '');
    get('batch-rating-name').textContent = currentLevel ? ratingLevels[currentLevel].label
      : ratings.some(rating => rating.rated) ? 'Mixed ratings' : 'Unrated';
    showEditor(ratingEdit, options, editingRating);
    showEditor(noteEdit, get('batch-note-fields'), editingNote);
    noteEdit.disabled = !editingNote && !notesAllowed;
    const noteText = get('batch-note-text');
    noteText.hidden = editingNote;
    noteText.textContent = currentNote === null ? 'Notes vary by stretch.' : currentNote || 'No notes';
    showEditor(addDrive, get('batch-drive-date'), addingDrive, 'Add drive');
    unknown.disabled = !addingDrive;
    get('batch-month-fields').hidden = month.disabled = year.disabled = !addingDrive || unknown.checked;
    const pending = !!level || noteChanged || addingDrive;
    const needsRatingForNote = noteChanged && !notesAllowed;
    get('batch-actions').hidden = !count || !pending;
    apply.disabled = !count || !pending || needsRatingForNote || callbacks.ratingsVersion() === undefined;
    const replacing = level ? ratings.filter(rating => rating.rated).length : 0;
    get('batch-overwrites').textContent = needsRatingForNote ? 'Choose a rating before saving a note on unrated stretches.' : replacing
      ? `Updates existing ratings on ${replacing} selected ${replacing === 1 ? 'stretch' : 'stretches'}.` : '';
    for (const choice of options.querySelectorAll('button')) {
      choice.setAttribute('aria-pressed', String(choice.value === level));
    }
  }

  function updateHistory() {
    const statistics = targets.map(target => target.drives && driveStatistics(target.drives, target.selection));
    get('batch-drive-count').textContent = common(statistics.map(stats =>
      stats ? `${stats.count.toLocaleString()}${stats.minimum ? '+' : ''}` : '—'), 'Varies');
    get('batch-drive-last').textContent = common(statistics.map(stats => formatDriveMonth(stats?.month)), 'Varies');
    historyToggle.setAttribute('aria-expanded', String(showingHistory));
    const history = get('batch-history');
    history.hidden = !showingHistory;
    if (!showingHistory) return;
    history.replaceChildren(...targets.map(target => {
      const row = document.createElement('li');
      const name = document.createElement('strong');
      name.textContent = target.label;
      const dates = document.createElement('small');
      const ranges = selectionRanges(target.selection);
      const drives = target.drives?.map(record => ({
        record, coverage: driveCoverage(record, ranges, 'routeRanges' in target.selection),
      })).filter(drive => drive.coverage).sort((a, b) => (b.record.month ?? '').localeCompare(a.record.month ?? ''));
      dates.textContent = drives?.length ? drives.map(({ record, coverage }) => {
        const date = formatDriveMonth(record.month);
        if (coverage === 'partial') return `${date} (part of stretch)`;
        if (coverage === 'earlier') return `${date} (earlier road geometry)`;
        return record.inferred ? `${date} (inferred)` : date;
      }).join(' · ') : drives ? 'No drives' : 'Drive history unavailable';
      row.append(name, dates);
      return row;
    }));
  }

  function updateSelection() {
    list.replaceChildren(...targets.map((target, index) => {
      const row = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = target.label;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', `Remove ${target.label} from selection`);
      remove.addEventListener('click', () => {
        targets.splice(index, 1);
        callbacks.message('');
        updateSelection();
        (list.querySelectorAll('button')[index] ?? list.querySelector('button') ?? panel).focus({ preventScroll: true });
      });
      row.append(label, remove);
      return row;
    }));
    updateHistory();
    updateFields();
    callbacks.redraw();
  }

  addRatingOptions(options, chosen => {
    level = level === chosen ? undefined : chosen;
    callbacks.message('');
    updateFields();
  });
  historyToggle.addEventListener('click', () => { showingHistory = !showingHistory; updateHistory(); });
  addDrive.addEventListener('click', () => { addingDrive = !addingDrive; updateFields(); });
  ratingEdit.addEventListener('click', () => {
    editingRating = !editingRating;
    if (!editingRating) level = undefined;
    updateFields();
  });
  noteEdit.addEventListener('click', () => {
    editingNote = !editingNote;
    noteChanged = false;
    note.value = editingNote ? common(targets.map(target => callbacks.ratingState(target.road, target.selection).note), null) ?? '' : '';
    updateFields();
    if (editingNote) note.focus({ preventScroll: true });
  });
  note.addEventListener('input', () => { noteChanged = true; updateFields(); });
  form.addEventListener('change', updateFields);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const version = callbacks.ratingsVersion();
    if (apply.disabled || version === undefined) return;
    const driveMonth = !addingDrive ? undefined
      : unknown.checked ? null : `${year.value.padStart(4, '0')}-${month.value}`;
    if (driveMonth !== undefined && !isDriveMonth(driveMonth)) {
      callbacks.message('Choose a valid drive month and year.');
      return;
    }
    if (driveMonth !== undefined && driveMonth !== driveIdsMonth) {
      for (const target of targets) target.driveId = newAtlasId();
      driveIdsMonth = driveMonth;
    }
    const edits = targets.map(({ reference, selection, driveId }) => ({
      road: reference, selection, driveId: driveMonth === undefined ? undefined : driveId,
    }));
    const notesAllowed = !!level || targets.every(target => callbacks.ratingState(target.road, target.selection).full);
    const changedNote = noteChanged && notesAllowed ? note.value.trim() : undefined;
    void callbacks.run(async () => {
      callbacks.message('Saving…');
      try {
        const saved = await atlasClient.saveBatchRating({
          version, targets: edits, driveMonth, value: level ? { level, note: changedNote } : undefined,
          note: level ? undefined : changedNote,
        });
        const count = edits.length;
        callbacks.saved(saved, `Saved changes to ${count} ${count === 1 ? 'stretch' : 'stretches'}.`);
      } catch (error) {
        if (error instanceof AtlasRequestError && error.status === 409) {
          await callbacks.refreshRatings().catch(() => undefined);
          updateFields();
        }
        throw error;
      }
    });
  });

  return {
    toggle(target: Target, name: string) {
      const ranges = selectionRanges(target.selection);
      const existing = targets.findIndex(item => {
        if (item.road.id !== target.road.id) return false;
        const saved = selectionRanges(item.selection);
        return saved.length === ranges.length && saved.every((range, index) => (
          Math.abs(range.from - ranges[index].from) <= roadRangeEpsilon
          && Math.abs(range.to - ranges[index].to) <= roadRangeEpsilon
        ));
      });
      if (existing !== -1) targets.splice(existing, 1);
      else {
        if (targets.length >= maxBatchRatingStretches) {
          callbacks.message(`Select up to ${maxBatchRatingStretches} stretches at a time.`);
          return;
        }
        if (targets.some(item => item.road.id === target.road.id
          && selectionRanges(item.selection).some(saved => ranges.some(range => overlaps(saved, range))))) {
          callbacks.message('Part of this stretch is already selected. Remove it before adding an overlapping stretch.');
          return;
        }
        const path = positionRoadLines(roadLines(target.road));
        const lines = ranges.flatMap(range => path.section(range.from, range.to));
        const label = target.selection.wholeRoad ? name : `${name} · ${(path.length
          * ranges.reduce((sum, range) => sum + range.to - range.from, 0) / 1000).toLocaleString(undefined, {
          maximumFractionDigits: 2,
        })} km`;
        targets.push({ ...target, label, lines, driveId: newAtlasId() });
      }
      callbacks.message('');
      updateSelection();
    },
    reset() {
      targets.length = 0;
      form.reset();
      const today = new Date();
      year.value = String(today.getFullYear());
      month.value = String(today.getMonth() + 1).padStart(2, '0');
      get<HTMLDetailsElement>('batch-selection').open = false;
      editingRating = editingNote = addingDrive = showingHistory = noteChanged = false;
      driveIdsMonth = level = undefined;
      updateSelection();
    },
    updateDrives(reference: RoadReference, drives: readonly DriveOnRoad[]) {
      const target = targets.find(item => item.reference === reference);
      if (target) {
        target.drives = drives;
        updateHistory();
      }
    },
    get dirty() { return !!level || noteChanged || addingDrive; },
    get lines() { return targets.flatMap(target => target.lines); },
  };
}

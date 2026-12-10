import { ratingLevels, type RatingLevel } from './road-rating';

export function addRatingOptions(container: HTMLElement, onChoose: (level: RatingLevel) => void) {
  for (const level of Object.keys(ratingLevels) as RatingLevel[]) {
    const { label, color } = ratingLevels[level];
    const choice = document.createElement('button');
    choice.type = 'button';
    choice.value = level;
    choice.className = 'rating-level';
    choice.setAttribute('aria-pressed', 'false');
    const dot = document.createElement('span');
    dot.className = 'rating-swatch';
    dot.setAttribute('aria-hidden', 'true');
    dot.style.setProperty('--rating-color', color);
    choice.append(dot, label);
    choice.addEventListener('click', () => onChoose(level));
    container.append(choice);
  }
}

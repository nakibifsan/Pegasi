/**
 * Central application configuration.
 * Change APP_NAME here to rebrand the entire application.
 */
export const APP_NAME = 'SkyFOV Stacker';

/** Default strip height (in rows) for Pass 2 out-of-core stacking. */
export const DEFAULT_STRIP_HEIGHT = 256;

/** Maximum number of brightest stars retained per frame for triangle matching. */
export const MAX_ALIGNMENT_STARS = 80;

/** Default margin (in rows) around a strip to account for frame rotation/shift. */
export const DEFAULT_STRIP_MARGIN = 64;

/** @param {unknown} value */
export const validDockerVersion = value => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value);

/** @param {unknown} value */
export const validK3sRelease = value => typeof value === 'string' && /^v1\.\d{1,3}\.\d{1,3}\+k3s\d{1,3}$/.test(value);

/** @param {unknown} value */
export const validHelmRelease = value => typeof value === 'string' && /^v4\.\d{1,3}\.\d{1,3}$/.test(value);

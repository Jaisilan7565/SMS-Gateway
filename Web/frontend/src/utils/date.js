// en-GB gives dd/mm/yyyy on every device, whatever its language settings
const DATE = { day: '2-digit', month: '2-digit', year: 'numeric' };
const TIME = { hour: '2-digit', minute: '2-digit', hour12: true };

const format = (value, options) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString('en-GB', options);
};

export const formatDateTime = (value) => format(value, { ...DATE, ...TIME });
export const formatDateTimeSeconds = (value) =>
  format(value, { ...DATE, ...TIME, second: '2-digit' });

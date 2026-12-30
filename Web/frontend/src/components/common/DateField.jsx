import React from 'react';
import { Calendar } from 'lucide-react';

/**
 * Native date picker that always reads dd/mm/yyyy. Browsers show the picked date in the
 * device's own format, and iPhones show an empty field as blank, so the native input sits
 * invisibly on top of our own text.
 */
export const DateField = ({ label, value, onChange, ...props }) => (
  <label className="block min-w-0">
    <span className="block text-[11px] font-medium text-muted mb-1">{label}</span>
    <span className="relative flex items-center justify-between gap-2 h-10 px-3 rounded-xl bg-card border border-line-strong text-[13px] focus-within:border-brand-700">
      <span className={value ? 'text-ink' : 'text-muted'}>
        {value ? value.split('-').reverse().join('/') : 'dd/mm/yyyy'}
      </span>
      <Calendar className="w-4 h-4 text-muted shrink-0" />
      <input
        type="date"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onClick={(e) => {
          try {
            e.currentTarget.showPicker?.();
          } catch {
            // The browser opens the picker itself
          }
        }}
        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        {...props}
      />
    </span>
  </label>
);

export default DateField;

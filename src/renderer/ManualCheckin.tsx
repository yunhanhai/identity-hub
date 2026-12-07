import { useId, useState, type Ref } from 'react';
import type { ManualCheckinResult } from '../core/types';

export function ManualCheckin({
  cycleKey,
  siteName,
  disabled,
  openInitially,
  pickerRef,
  save,
}: {
  cycleKey: string;
  siteName: string;
  disabled: boolean;
  openInitially: boolean;
  pickerRef: Ref<HTMLSelectElement>;
  save: (result: ManualCheckinResult) => void;
}) {
  const hint = useId();
  const [result, setResult] = useState<ManualCheckinResult | ''>('');

  return (
    <details
      className="manual-checkin"
      open={openInitially}
      onToggle={(event) => {
        if (!event.currentTarget.open) setResult('');
      }}
    >
      <summary>记录原站核实结果</summary>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (result && !disabled) save(result);
        }}
      >
        <p id={hint}>
          请在身份窗口核对 {siteName} 的账号和 {cycleKey} 的签到状态。
        </p>
        <label>
          原站显示
          <select
            ref={pickerRef}
            aria-describedby={hint}
            value={result}
            disabled={disabled}
            onChange={(event) => setResult(event.target.value as ManualCheckinResult | '')}
          >
            <option value="" disabled>
              请选择签到状态
            </option>
            <option value="checked">原站显示已签到</option>
            <option value="unchecked">原站显示尚未签到</option>
          </select>
        </label>
        {result === 'unchecked' && <p>保存后，账号符合条件时可以手动补签。</p>}
        <button className="button secondary" type="submit" disabled={disabled || !result}>
          保存核实结果
        </button>
      </form>
    </details>
  );
}

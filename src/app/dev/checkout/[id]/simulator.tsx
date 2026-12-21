'use client';
import { useState } from 'react';
import { api } from '@/components/client';

export function SimulatedCheckout({
  id,
  success,
  cancel,
  paid,
}: {
  id: string;
  success: string;
  cancel: string;
  paid: boolean;
}) {
  const [error, setError] = useState(false);
  const send = (outcome: string) => async () => {
    const r = await api<{ delivered: boolean }>(`/dev/checkout/${id}`, { body: { outcome } });
    if (r.ok && r.data.delivered) window.location.assign(success);
    else setError(true);
  };
  const actions = paid
    ? { refund: 'Refund in full', partial_refund: 'Refund half', dispute: 'Open a dispute' }
    : { paid: 'Pay', failed: 'Payment fails', expired: 'Session expires' };
  return (
    <div className="stack">
      {error && <p role="alert">The event was not accepted.</p>}
      {Object.entries(actions).map(([k, label]) => (
        <button key={k} type="button" className={`btn ${k === 'paid' ? 'primary' : ''}`} onClick={send(k)}>
          {label}
        </button>
      ))}
      <a className="btn" href={paid ? success : cancel}>
        {paid ? 'Back to the order' : 'Cancel and go back'}
      </a>
    </div>
  );
}

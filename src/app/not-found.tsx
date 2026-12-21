import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="narrow stack">
      <h1>404</h1>
      <p>Lapa nav atrasta. / Page not found.</p>
      <Link className="btn" href="/">
        ProBaller Arena
      </Link>
    </main>
  );
}

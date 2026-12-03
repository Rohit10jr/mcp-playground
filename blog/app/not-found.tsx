import Link from "next/link";

export default function NotFound() {
  return (
    <>
      <h1>Not found</h1>
      <p className="empty">
        That post does not exist. <Link href="/">Back to all posts</Link>
      </p>
    </>
  );
}

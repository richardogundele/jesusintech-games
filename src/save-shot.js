export async function saveShot(name, url) {
  const token = sessionStorage.getItem('devWriteToken');
  if (!token) throw new Error('Set devWriteToken for this tab before saving screenshots.');
  const response = await fetch(`/__shot?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token },
    body: url,
  });
  if (!response.ok) throw new Error(`Screenshot save failed (${response.status})`);
}

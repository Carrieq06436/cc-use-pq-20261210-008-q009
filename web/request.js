async function unpack(res) {
  const payload = await res.json();
  if (!res.ok) throw Object.assign(new Error(payload.message), { code: payload.code, detail: payload.context });
  return payload;
}

export async function load(resource, signal) {
  return unpack(await fetch('/v1/' + resource, { signal }));
}

export async function apply(operation, values) {
  const opts = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Operation-Id': crypto.randomUUID() },
    body: JSON.stringify(values),
  };
  const endpoint = '/v1/work/' + operation;
  let response;
  try {
    response = await fetch(endpoint, opts);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    response = await fetch(endpoint, opts);
  }
  return unpack(response);
}

export const MIN_SIGNATURE_POINTS = 20;

interface SigningMetadata {
  agencyName: string;
  clientName: string;
  workerName: string;
  formName: string;
  method?: 'otp' | 'drawn_signature' | 'aadhaar_esign';
  stepNumber: number;
  totalForms: number;
  declarationText: string;
}

function getTokenFromPath(): string {
  const parts = window.location.pathname.split('/').filter(Boolean);
  if (parts[0] === 's' && parts[1]) return parts[1];
  return new URLSearchParams(window.location.search).get('token') ?? '';
}

async function boot() {
  const token = getTokenFromPath();
  const orgEl = document.getElementById('orgMeta')!;
  const titleEl = document.getElementById('formTitle')!;
  const stepEl = document.getElementById('stepCounter')!;
  const mainEl = document.getElementById('mainContent')!;

  if (!token) {
    titleEl.textContent = 'अमान्य लिंक';
    mainEl.innerHTML = '<div class="decl">यह हस्ताक्षर लिंक अमान्य है। कृपया WhatsApp से सही लिंक खोलें।</div>';
    return;
  }

  const res = await fetch(`/api/v1/sign/${encodeURIComponent(token)}`);
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    titleEl.textContent = 'लिंक समाप्त हो गया';
    mainEl.innerHTML = `<div class="decl">${err.error?.message ?? 'यह हस्ताक्षर लिंक पहले उपयोग हो चुका है या समाप्त हो गया है।'}</div>`;
    return;
  }

  const meta = (await res.json()) as SigningMetadata;
  orgEl.textContent = `🔒 sign.saathi · ${meta.agencyName}`;
  titleEl.textContent = `${meta.formName} · ${meta.method === 'aadhaar_esign' ? 'आधार eSign' : 'हस्ताक्षर'}`;
  stepEl.textContent = `${meta.stepNumber} / ${meta.totalForms}`;

  if (meta.method === 'aadhaar_esign') {
    mainEl.innerHTML = `
      <div class="decl">
        <b style="color:#11201a">आधार eSign घोषणा</b><br />
        ${meta.declarationText}
      </div>
      <label class="consent-label">
        <input type="checkbox" id="esignAgree" />
        <span>मैं आधार OTP के ज़रिए इस फ़ॉर्म पर डिजिटल हस्ताक्षर (eSign) करने के लिए सहमत हूँ।</span>
      </label>
      <div class="footer" style="padding:12px 0 0">
        <button type="button" id="esignBtn" class="submit-btn" disabled>🔐 आधार eSign के साथ साइन करें</button>
        <div id="esignErr" style="text-align:center;font-size:13px;color:#a8360a"></div>
      </div>
    `;
    const agree = document.getElementById('esignAgree') as HTMLInputElement;
    const btn = document.getElementById('esignBtn') as HTMLButtonElement;
    const errEl = document.getElementById('esignErr')!;
    agree.addEventListener('change', () => {
      btn.disabled = !agree.checked;
    });
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'आधार eSign पोर्टल खुल रहा है…';
      errEl.textContent = '';
      const r = await fetch(`/api/v1/sign/${encodeURIComponent(token)}/esign`, { method: 'POST' });
      if (r.ok) {
        const j = (await r.json()) as { redirectUrl: string };
        window.location.href = j.redirectUrl;
      } else {
        errEl.textContent = 'eSign शुरू नहीं हो पाया। कृपया दोबारा कोशिश करें।';
        btn.disabled = false;
        btn.textContent = '🔐 आधार eSign के साथ साइन करें';
      }
    });
    return;
  }

  const nowLabel = new Date().toLocaleString('hi-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  mainEl.innerHTML = `
    <div class="decl">
      <b style="color:#11201a">घोषणा</b><br />
      ${meta.declarationText}
    </div>
    <div style="font-weight:700">नीचे बॉक्स में उंगली से साइन करें</div>
    <div class="pad-wrap">
      <canvas id="sigCanvas" width="380" height="170"></canvas>
      <div class="pad-line"></div>
    </div>
    <div class="row">
      <button type="button" id="clearBtn" class="link-btn">मिटाएँ, फिर से करें</button>
      <span style="color:#5a6a63">${nowLabel}</span>
    </div>
    <label class="consent-label">
      <input type="checkbox" id="agreeCheck" />
      <span>मैंने फ़ॉर्म पढ़/सुन लिया है और यह मेरा हस्ताक्षर है।</span>
    </label>
    <div class="footer" style="padding:8px 0 0">
      <button type="button" id="submitBtn" class="submit-btn" disabled>✓ साइन जमा करें</button>
      <div style="text-align:center;font-size:12.5px;color:#5a6a63">
        साइन जमा करने के बाद आप WhatsApp पर वापस जा सकते हैं
      </div>
    </div>
  `;

  const canvas = document.getElementById('sigCanvas') as HTMLCanvasElement;
  const ctx = canvas.getContext('2d')!;
  ctx.lineWidth = 2.8;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#11201a';

  let drawing = false;
  let pointCount = 0;

  const agreeCheck = document.getElementById('agreeCheck') as HTMLInputElement;
  const submitBtn = document.getElementById('submitBtn') as HTMLButtonElement;
  const clearBtn = document.getElementById('clearBtn') as HTMLButtonElement;

  const updateSubmitState = () => {
    submitBtn.disabled = !(pointCount >= MIN_SIGNATURE_POINTS && agreeCheck.checked);
  };

  const getPos = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  canvas.addEventListener('pointerdown', (e) => {
    drawing = true;
    canvas.setPointerCapture(e.pointerId);
    const pos = getPos(e);
    ctx.beginPath();
    ctx.moveTo(pos.x, pos.y);
    pointCount++;
    updateSubmitState();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const pos = getPos(e);
    ctx.lineTo(pos.x, pos.y);
    ctx.stroke();
    pointCount++;
    updateSubmitState();
  });

  const endDraw = () => {
    drawing = false;
  };
  canvas.addEventListener('pointerup', endDraw);
  canvas.addEventListener('pointercancel', endDraw);

  clearBtn.addEventListener('click', () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    pointCount = 0;
    updateSubmitState();
  });

  agreeCheck.addEventListener('change', updateSubmitState);

  submitBtn.addEventListener('click', async () => {
    submitBtn.disabled = true;
    submitBtn.textContent = 'जमा हो रहा है…';
    const signaturePng = canvas.toDataURL('image/png');
    const postRes = await fetch(`/api/v1/sign/${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signaturePng, accepted: true, pointCount }),
    });
    if (postRes.ok) {
      mainEl.innerHTML = `
        <div class="banner-ok">
          ✓ आपके हस्ताक्षर सफलतापूर्वक जमा हो गए!<br />
          <span style="font-weight:400;font-size:14px">अब आप WhatsApp पर वापस जा सकते हैं।</span>
        </div>`;
    } else {
      submitBtn.textContent = '✓ साइन जमा करें';
      updateSubmitState();
    }
  });
}

boot().catch(() => {});

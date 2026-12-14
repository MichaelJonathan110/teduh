// Model 3D pejalan kaki (three.js) yang dirender langsung di dalam konteks
// WebGL MapLibre sebagai custom layer. Model dibuat prosedural (low-poly):
// kaki & lengan berayun, badan sedikit naik-turun, cincin di tanah berwarna
// oranye saat terkena terik dan biru saat di bawah bayangan, plus "sinar"
// matahari yang menembak ke kepala ketika terpapar.

const THREE_URL = 'https://unpkg.com/three@0.170.0/build/three.module.min.js';
let THREE = null;

export async function loadThree() {
  THREE ??= await import(THREE_URL);
  return THREE;
}

const PALETTE = {
  shady: { shirt: 0x284860, pants: 0x1e2a36, accent: 0x6fa3c7 },
  fast: { shirt: 0xe0512a, pants: 0x3a2a24, accent: 0xf3a26b },
};

function buildWalker(T, kind) {
  const p = PALETTE[kind];
  const mat = (color, extra = {}) => new T.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.02, flatShading: true, ...extra });
  const skin = mat(0xc99a72);
  const root = new T.Group();
  const body = new T.Group();
  root.add(body);

  const torso = new T.Mesh(new T.CapsuleGeometry(0.2, 0.46, 3, 8), mat(p.shirt));
  torso.position.y = 1.2;
  body.add(torso);
  const head = new T.Mesh(new T.IcosahedronGeometry(0.15, 1), skin);
  head.position.y = 1.67;
  body.add(head);
  // topi caping / topi bundar
  const hat = new T.Mesh(new T.ConeGeometry(0.3, 0.14, 12), mat(kind === 'shady' ? 0xd9c49a : 0x2b2b2b));
  hat.position.y = 1.8;
  body.add(hat);

  const limb = (len, r, color) => {
    const g = new T.CapsuleGeometry(r, len, 2, 6);
    g.translate(0, -len / 2 - r, 0); // poros di pangkal
    return new T.Mesh(g, mat(color));
  };
  const legL = limb(0.62, 0.075, p.pants); legL.position.set(-0.1, 0.92, 0);
  const legR = limb(0.62, 0.075, p.pants); legR.position.set(0.1, 0.92, 0);
  const armL = limb(0.46, 0.055, p.shirt); armL.position.set(-0.27, 1.44, 0);
  const armR = limb(0.46, 0.055, p.shirt); armR.position.set(0.27, 1.44, 0);
  body.add(legL, legR, armL, armR);

  // Payung untuk pejalan "teduh" — ikon yang langsung terbaca.
  let umbrella = null;
  if (kind === 'shady') {
    umbrella = new T.Group();
    const canopy = new T.Mesh(new T.ConeGeometry(0.62, 0.28, 10, 1, true), mat(0x4f7594, { side: T.DoubleSide }));
    canopy.position.y = 2.12;
    const stick = new T.Mesh(new T.CylinderGeometry(0.015, 0.015, 0.8, 5), mat(0x222222));
    stick.position.y = 1.75;
    umbrella.add(canopy, stick);
    umbrella.position.x = 0.2;
    umbrella.visible = false;
    body.add(umbrella);
  }

  // Cincin tanah
  const ring = new T.Mesh(new T.RingGeometry(0.55, 0.85, 32), new T.MeshBasicMaterial({ color: 0x6fa3c7, transparent: true, opacity: 0.75, side: T.DoubleSide, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.03;
  root.add(ring);
  const disc = new T.Mesh(new T.CircleGeometry(0.55, 32), new T.MeshBasicMaterial({ color: 0x6fa3c7, transparent: true, opacity: 0.22, side: T.DoubleSide, depthWrite: false }));
  disc.rotation.x = -Math.PI / 2;
  disc.position.y = 0.02;
  root.add(disc);

  // Sinar matahari (silinder tipis dari kepala ke arah matahari)
  const beam = new T.Mesh(new T.CylinderGeometry(0.03, 0.09, 1, 6, 1, true), new T.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0.55, depthWrite: false }));
  beam.geometry.translate(0, 0.5, 0);
  const beamPivot = new T.Group();
  beamPivot.position.y = 1.75;
  beamPivot.add(beam);
  beam.scale.y = 7;
  root.add(beamPivot);

  return { root, body, legL, legR, armL, armR, ring, disc, beamPivot, beam, umbrella, head };
}

export class WalkerLayer {
  constructor(origin) {
    this.id = 'walkers';
    this.type = 'custom';
    this.renderingMode = '3d';
    this.origin = origin; // [lng, lat]
    this.walkers = new Map();
    this.sun = { altitude: 45, azimuth: 180 };
    this.visible = true;
    this.exaggerate = 1;
  }

  async onAdd(map, gl) {
    this.map = map;
    const T = THREE;
    this.camera = new T.Camera();
    this.scene = new T.Scene();
    this.hemi = new T.HemisphereLight(0xfff4e0, 0x55606a, 1.25);
    this.sunLight = new T.DirectionalLight(0xffffff, 2.2);
    this.scene.add(this.hemi, this.sunLight);
    this.renderer = new T.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true });
    this.renderer.autoClear = false;
    this.setOrigin(this.origin);
  }

  setOrigin([lng, lat]) {
    const mc = maplibregl.MercatorCoordinate.fromLngLat([lng, lat], 0);
    this.originMc = mc;
    this.scale = mc.meterInMercatorCoordinateUnits();
    const T = THREE;
    this.transform = new T.Matrix4()
      .makeTranslation(mc.x, mc.y, mc.z)
      .scale(new T.Vector3(this.scale, -this.scale, this.scale))
      .multiply(new T.Matrix4().makeRotationAxis(new T.Vector3(1, 0, 0), Math.PI / 2));
  }

  /** lng/lat → meter lokal (x timur, z selatan). */
  local([lng, lat]) {
    const mc = maplibregl.MercatorCoordinate.fromLngLat([lng, lat], 0);
    return [(mc.x - this.originMc.x) / this.scale, (mc.y - this.originMc.y) / this.scale];
  }

  add(key, kind) {
    const w = buildWalker(THREE, kind);
    this.scene.add(w.root);
    this.walkers.set(key, { ...w, kind, phase: 0, exposed: false, pulse: 0 });
    return this.walkers.get(key);
  }

  clear() {
    for (const w of this.walkers.values()) this.scene.remove(w.root);
    this.walkers.clear();
    this.map?.triggerRepaint();
  }

  /**
   * @param key       id pejalan
   * @param lnglat    posisi
   * @param heading   derajat kompas (0 = utara)
   * @param exposed   terkena terik?
   * @param moving    sedang berjalan?
   */
  update(key, { lnglat, heading, exposed, moving, dt = 0.016 }) {
    const w = this.walkers.get(key);
    if (!w) return;
    const [x, z] = this.local(lnglat);
    w.root.position.set(x, 0, z);
    w.root.rotation.y = -(heading * Math.PI) / 180; // model menghadap -z (utara) saat heading 0
    if (this.sunVec) {
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), this.sunVec);
      const inv = new THREE.Quaternion().setFromEuler(w.root.rotation).invert();
      w.beamPivot.quaternion.copy(inv.multiply(q));
    }
    if (moving) w.phase += dt * 9;
    const swing = moving ? Math.sin(w.phase) * 0.6 : 0;
    w.legL.rotation.x = swing;
    w.legR.rotation.x = -swing;
    w.armL.rotation.x = -swing * 0.8;
    w.armR.rotation.x = swing * 0.8;
    w.body.position.y = moving ? Math.abs(Math.cos(w.phase)) * 0.05 : 0;
    w.exposed = exposed;
    w.pulse += dt;
    const col = exposed ? 0xe0512a : 0x3f88b0;
    w.ring.material.color.setHex(col);
    w.disc.material.color.setHex(col);
    const s = 1 + (exposed ? Math.sin(w.pulse * 6) * 0.12 : 0);
    w.ring.scale.set(s, s, s);
    w.beamPivot.visible = exposed && this.sun.altitude > 2;
    if (w.umbrella) w.umbrella.visible = exposed;
    const k = this.exaggerate;
    w.root.scale.set(k, k, k);
  }

  setSun(sun) {
    this.sun = sun;
    if (!this.sunLight) return;
    const alt = (Math.max(sun.altitude, 3) * Math.PI) / 180;
    const az = (sun.azimuth * Math.PI) / 180;
    // vektor ke matahari dalam koordinat lokal (x timur, y atas, z selatan)
    const v = new THREE.Vector3(Math.sin(az) * Math.cos(alt), Math.sin(alt), -Math.cos(az) * Math.cos(alt));
    this.sunLight.position.copy(v.clone().multiplyScalar(100));
    this.sunLight.intensity = sun.altitude > 0 ? 2.4 : 0.3;
    this.hemi.intensity = sun.altitude > 0 ? 1.25 : 0.55;
    this.sunVec = v.normalize(); // dipakai update() untuk mengarahkan sinar ke matahari
  }

  render(gl, arg) {
    if (!this.visible || !this.walkers.size) return;
    const m = arg?.defaultProjectionData?.mainMatrix ?? arg?.modelViewProjectionMatrix ?? arg;
    this.camera.projectionMatrix = new THREE.Matrix4().fromArray(m).multiply(this.transform);
    this.renderer.resetState();
    this.renderer.render(this.scene, this.camera);
  }
}

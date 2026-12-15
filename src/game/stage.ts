import * as THREE from 'three';
import type { Raid } from './raid';
import type { Battle } from './battle';

export function stage(raid: Raid) {
  const group = new THREE.Group();
  group.name = 'RaidStage';
  const round = raid.shape === 'round';
  const width = raid.width, depth = round ? width : raid.depth;
  const floor = new THREE.Mesh(round ? new THREE.CylinderGeometry(width / 2, width / 2, 1, 128)
    : new THREE.BoxGeometry(width, 1, depth), new THREE.MeshStandardMaterial({color: 0x283340, roughness: 0.68}));
  floor.position.y = -0.5;
  floor.receiveShadow = true;
  group.add(floor);
  const vertices: THREE.Vector3[] = [];
  for (let offset = 0; offset < width / 2; offset += 2) {
    const extent = round ? Math.sqrt(width * width / 4 - offset * offset) : depth / 2;
    for (const sign of [-1, 1]) vertices.push(new THREE.Vector3(sign * offset, 0.01, -extent), new THREE.Vector3(sign * offset, 0.01, extent));
  }
  for (let offset = 0; offset < depth / 2; offset += 2) {
    const extent = round ? Math.sqrt(width * width / 4 - offset * offset) : width / 2;
    for (const sign of [-1, 1]) vertices.push(new THREE.Vector3(-extent, 0.01, sign * offset), new THREE.Vector3(extent, 0.01, sign * offset));
  }
  group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(vertices),
    new THREE.LineBasicMaterial({color: raid.color, transparent: true, opacity: 0.16})));
  const trim = new THREE.MeshBasicMaterial({color: raid.color});
  for (const inset of [0.1, 0.55]) {
    const thickness = inset === 0.1 ? 0.14 : 0.035;
    if (round) {
      const radius = width / 2 - inset;
      const ring = new THREE.Mesh(new THREE.RingGeometry(radius - thickness, radius, 128), trim);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.02;
      group.add(ring);
    } else {
      for (const sign of [-1, 1]) {
        const edge = new THREE.Mesh(new THREE.BoxGeometry(width - inset * 2, 0.03, thickness), trim);
        edge.position.z = sign * (depth / 2 - inset);
        const side = new THREE.Mesh(new THREE.BoxGeometry(thickness, 0.03, depth - inset * 2), trim);
        side.position.x = sign * (width / 2 - inset);
        group.add(edge, side);
      }
    }
  }
  for (const trap of raid.traps ?? []) {
    const plate = new THREE.Mesh(new THREE.RingGeometry(0.43,0.62,6),new THREE.MeshBasicMaterial({color:0xff6377}));
    plate.rotation.x=-Math.PI/2;
    plate.position.set(trap.x,0.045,trap.z);
    group.add(plate);
  }
  if (raid.echo) {
    const moon = new THREE.Group();
    moon.name = 'MoonCore';
    moon.position.set(raid.echo.x,2.35,raid.echo.z);
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(1.3),new THREE.MeshStandardMaterial({color:0x8755cb,emissive:0x301157,metalness:0.6,roughness:0.28}));
    gem.scale.y = 1.4;
    const light = new THREE.MeshBasicMaterial({color:0xe1caff});
    const cage = new THREE.Mesh(new THREE.OctahedronGeometry(1.55),new THREE.MeshBasicMaterial({color:0xcba0ff,wireframe:true}));
    cage.scale.y = 1.38;
    moon.add(gem,cage);
    for (const sign of [-1,1]) {
      const orbit = new THREE.Mesh(new THREE.TorusGeometry(1.85,0.035,8,72),light);
      orbit.rotation.x = sign*0.92;
      const satellite = new THREE.Mesh(new THREE.OctahedronGeometry(0.24),light);
      satellite.position.set(sign*1.85,0,0);
      orbit.add(satellite);
      moon.add(orbit);
    }
    const base = new THREE.Mesh(new THREE.RingGeometry(1.83,1.94,72),light);
    base.name = 'MoonBase';
    base.rotation.x = -Math.PI/2;
    base.position.set(raid.echo.x,0.06,raid.echo.z);
    group.add(moon,base);
  }
  for (const [index,ally] of (raid.allies ?? []).entries()) {
    const figure = new THREE.Group();
    figure.name = `Ally${index}`;
    figure.position.set(ally.x,0,ally.z);
    const aura = new THREE.MeshBasicMaterial({color:0x64ffce,transparent:true,opacity:0.72});
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.32,0.62,6,12),aura);
    body.position.y = 0.72;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.26,16,12),aura);
    head.position.y = 1.7;
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.51,0.59,32),aura);
    ring.rotation.x = -Math.PI/2;
    ring.position.y = 0.06;
    figure.add(body,head,ring);
    const seal = new THREE.Mesh(new THREE.OctahedronGeometry(0.36),new THREE.MeshBasicMaterial({color:0xffdb56}));
    seal.name = `Seal${index}`;
    seal.position.y = 2.55;
    seal.visible = false;
    figure.add(seal);
    group.add(figure);
  }
  return group;
}

export function animateStage(group:THREE.Group,time:number,receiver:number,casting:boolean,battle:Battle,raid:Raid) {
  raid.allies?.forEach((ally,index)=>{
    const figure = group.getObjectByName(`Ally${index}`)!;
    figure.position.set(ally.x,0,ally.z);
    figure.scale.y = battle.hp[index]===0 ? 0.12 : 1;
  });
  const moon = group.getObjectByName('MoonCore');
  if (moon) {
    moon.visible = group.getObjectByName('MoonBase')!.visible = !battle.echo.maxHp || battle.echo.alive;
    moon.rotation.y = time*0.85;
    moon.position.y = 2.35+Math.sin(time*2)*0.13;
    moon.scale.setScalar(casting ? 1.09+0.05*Math.sin(time*7) : 1);
  }
  if (group.userData.receiver === receiver) return;
  const old = group.getObjectByName(`Seal${group.userData.receiver}`);
  const next = group.getObjectByName(`Seal${receiver}`);
  if (old) old.visible = false;
  if (next) next.visible = true;
  group.userData.receiver = receiver;
}

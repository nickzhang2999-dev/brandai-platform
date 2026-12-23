import { z } from 'zod';
import type { PublishedCase } from './protocol';
import type { LibraryInput } from './library-scope';
import { LIVE_LIBRARY } from './preview-libraries';

const internalSources = new Set(['potw','adsofbrands','bpando','itsnicethat','huaban','zcool','behance']);

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const LibraryRecipient = z.object({kind:z.literal('library'),origin:z.string().url().refine(value=>{const u=new URL(value);return u.protocol==='https:'&&u.origin===value;}),library_id:id}).strict();
const basisFields={policy_id: id, policy_sha256: hash,
  purpose: z.literal('company_internal_inspiration'), authorized_at: z.string().datetime({ offset: true }),
  source_id: id, asset_id: id, revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  sha256: hash, input_binding: hash,
  authorization_source: z.literal('operator_policy'),
};
const LibraryPublication = z.object({...basisFields,schema_version:z.literal(2),recipient:LibraryRecipient}).strict();
export const PublicationUseBasis = z.discriminatedUnion('schema_version',[
  z.object({...basisFields,schema_version:z.literal(1),recipient:z.object({ origin: z.string().url().refine(value => { const u = new URL(value); return u.protocol === 'https:' && u.origin === value; }), workspace_id: id }).strict()}).strict(),
  LibraryPublication,
  z.object({
    schema_version: z.literal(3),
    recipient: LibraryRecipient,
    case_id: id,
    revision: basisFields.revision,
    images: z.array(z.object({image_id: id, source_id: id, grant: LibraryPublication}).strict()).min(2).max(500),
  }).strict(),
]);

function publicationUseBasis(value: PublishedCase) {
  const editorial = value.editorial;
  if (!editorial || typeof editorial !== 'object' || Array.isArray(editorial) || !('publication_use_basis' in editorial)) return null;
  return PublicationUseBasis.parse(editorial.publication_use_basis);
}

export function validatePublicationBinding(value: PublishedCase) {
  const basis = publicationUseBasis(value);
  if (!basis) return null;
  const bindImage = (image: PublishedCase['images'][number], digest: string) => {
    if (!new RegExp(`^images/${digest}\\.(?:png|jpe?g|webp)$`).test(image.path)) throw new Error('Publication image binding mismatch');
    return {path: image.path, sha256: digest};
  };
  if (basis.schema_version !== 3) {
    if (basis.asset_id !== value.case_id || basis.revision !== value.revision || value.images.length !== 1) throw new Error('Publication source binding mismatch');
    return {basis, imageBindings: [bindImage(value.images[0]!, basis.sha256)]};
  }

  if (basis.case_id !== value.case_id || basis.revision !== value.revision || basis.images.length !== value.images.length) throw new Error('Publication source binding mismatch');
  const grants = new Map(basis.images.map(entry => [entry.image_id, entry]));
  if (grants.size !== basis.images.length) throw new Error('Duplicate publication image grant');
  const imageBindings = value.images.map(image => {
    const entry = grants.get(image.image_id);
    if (!entry || entry.source_id !== image.source_id || entry.grant.asset_id !== value.case_id || entry.grant.revision !== value.revision) throw new Error('Publication source binding mismatch');
    const {recipient, sha256} = entry.grant;
    if (recipient.origin !== basis.recipient.origin || recipient.library_id !== basis.recipient.library_id) throw new Error('Publication recipient mismatch');
    return bindImage(image, sha256);
  });
  return {basis, imageBindings};
}

export function assertPublicationImageChecksums(
  publication: ReturnType<typeof validatePublicationBinding>,
  checksumAt: (path: string) => string | undefined,
) {
  if (publication?.imageBindings.some(image => checksumAt(image.path) !== image.sha256)) throw new Error('Publication image checksum mismatch');
}

export function assertEnvelopeScope(value:{schema_version:number;recipient?:unknown},input:LibraryInput,origin:string|null) {
  const library=typeof input==='string'?{id:input,kind:'WORKSPACE',legacyWorkspaceId:input}:input;
  if(library.kind==='SHARED') {
    if(value.schema_version!==2||!origin)throw new Error('Publication recipient mismatch');
    const recipient=LibraryRecipient.parse(value.recipient);
    if(recipient.library_id!==library.id||recipient.origin!==origin)throw new Error('Publication recipient mismatch');
  }else if(value.schema_version!==1||value.recipient!==undefined)throw new Error('Publication recipient mismatch');
}
export function assertPublicationScope(value: PublishedCase, input: LibraryInput, origin: string | null) {
  const library=typeof input==='string'?{id:input,kind:'WORKSPACE',legacyWorkspaceId:input}:input;
  const publication = validatePublicationBinding(value), basis = publication?.basis;
  if(library.kind==='SHARED') {
    if(!basis||basis.schema_version===1||!origin||basis.recipient.origin!==origin||basis.recipient.library_id!==library.id)throw new Error('Publication recipient mismatch');
    if (library.id === LIVE_LIBRARY) {
      const grants = basis.schema_version === 3 ? basis.images.map(item => item.grant) : [basis];
      if (grants.some(grant => !internalSources.has(grant.source_id))) throw new Error('Source outside approved preview scope');
    }
  }else if(basis&&(basis.schema_version!==1||!origin||basis.recipient.origin!==origin||basis.recipient.workspace_id!==library.legacyWorkspaceId))throw new Error('Publication recipient mismatch');
  return publication;
}

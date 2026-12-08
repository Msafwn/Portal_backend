import { v2 as cloudinary } from 'cloudinary';
import { ApiError } from '../utils/ApiError.js';

const getConfiguredCloudinary = () => {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;

  if (!cloudName || !apiKey || !apiSecret) {
    throw new ApiError(
      503,
      'Cloudinary storage is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in the backend environment.'
    );
  }

  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
    secure: true,
  });

  return cloudinary;
};

const uploadBufferToCloudinary = (buffer, options, assetType) => {
  const client = getConfiguredCloudinary();

  return new Promise((resolve, reject) => {
    const uploadStream = client.uploader.upload_stream(
      options,
      (error, result) => {
        if (error) {
          reject(
            new ApiError(
              502,
              `Cloudinary ${assetType} upload failed: ${error.message}`
            )
          );
          return;
        }

        if (!result?.public_id) {
          reject(new ApiError(502, 'Cloudinary did not return an asset ID.'));
          return;
        }

        resolve(result);
      }
    );

    uploadStream.end(buffer);
  });
};

export const uploadResumeToCloudinary = (buffer, publicId) =>
  uploadBufferToCloudinary(
    buffer,
    {
      resource_type: 'raw',
      type: 'authenticated',
      public_id: publicId,
      overwrite: false,
      use_filename: false,
      unique_filename: false,
      tags: ['candidate-resume'],
      headers: 'X-Robots-Tag: noindex',
    },
    'resume'
  );

export const uploadAvatarToCloudinary = (buffer, publicId) =>
  uploadBufferToCloudinary(
    buffer,
    {
      resource_type: 'image',
      type: 'upload',
      public_id: publicId,
      overwrite: true,
      use_filename: false,
      unique_filename: false,
      tags: ['candidate-avatar'],
    },
    'avatar'
  );

export const getAuthenticatedResumeDeliveryUrl = (publicId) => {
  const client = getConfiguredCloudinary();

  return client.url(publicId, {
    resource_type: 'raw',
    type: 'authenticated',
    sign_url: true,
    secure: true,
  });
};

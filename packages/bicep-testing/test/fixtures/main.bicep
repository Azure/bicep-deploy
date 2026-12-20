param publicAccess bool

module storage './storage.bicep' = {
  name: 'storage'
  params: {
    publicAccess: publicAccess
  }
}

output deploymentName string = deployment().name
output publicAccess bool = publicAccess
